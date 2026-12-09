import { devices, expect, test, type Page } from "@playwright/test";
import {
  assetDisplayName,
  assetHref,
  assetKindFromUrl,
  detectAssetKind,
  isUploadAssetUrl,
  normalizeAssetUrl,
  parseEvents,
  uploadAssetUrl,
  type Node as BurrowNode,
} from "@burrowai/types";
import { fixtureBurrow } from "./fixtures.ts";
import { countAssets, readAssets, readNodeRow, resetDemoBurrow } from "./db.ts";
import { card, openBurrows, signIn } from "./helpers.ts";
import {
  assetUrl,
  isAnswerReviewCall,
  PDF_BYTES,
  PNG_BYTES,
  startMockProvider,
  toolCallReply,
  type MockCall,
  type MockProvider,
} from "./mock-provider.ts";

const BODY = "The asset is attached to this card.";
const REVIEW = JSON.stringify({
  title: "Attached evidence",
  followups: ["What does the image show?", "Where does the PDF lead?", "What is in the PDF?"],
  blockingIssues: [],
  minorIssues: [],
  revisionSummary: "",
});
const answerReply = (call: MockCall) =>
  isAnswerReviewCall(call) ? { content: REVIEW } : { content: BODY };
const KEY = "sk-asset-test";

let provider: MockProvider;

test.beforeAll(async () => {
  provider = await startMockProvider({ latencyMs: 0 });
});

test.afterAll(() => provider.close());

test.beforeEach(() => {
  resetDemoBurrow();
  provider.reset();
  // Back to the default replies, including provider verification.
  provider.setReply();
});

const connect = async (page: Page, kind: "model" | "search") => {
  const response = await page.request.post(`/api/settings/${kind}`, {
    data: { baseUrl: provider.url, model: `mock/${kind}`, apiKey: KEY },
  });
  expect(response.ok()).toBe(true);
  provider.reset();
};

// The model asks for the URL once, then answers from the tool result.
const useAssetTool = (url: string) =>
  provider.setReply((call) => {
    if (isAnswerReviewCall(call)) return { content: REVIEW };
    if (call.maxResults !== undefined) return { content: "Page evidence https://page.example/read" };
    if (!call.messages.some((message) => message.role === "tool")) return toolCallReply(url);
    return { content: BODY };
  });

const doneNode = (body: string) => {
  const events = parseEvents(body);
  const done = events.at(-1);
  if (done?.type !== "node.done") {
    throw new Error(`ask failed: ${done?.type} ${done?.type === "node.error" ? done.node.error : ""}`);
  }
  return done.node as BurrowNode;
};

const ask = async (page: Page, question: string) =>
  doneNode(
    await (
      await page.request.post("/api/ask", {
        data: { parentId: "node_root", origin: { question } },
      })
    ).text(),
  );

type Upload = { name: string; mimeType: string; buffer: Buffer };

// Same wire shape the browser's FormData sends: one payload part, then files.
const uploadForm = (payload: object, files: Upload[]) => {
  const form = new FormData();
  form.append("payload", JSON.stringify(payload));
  for (const file of files) {
    form.append("files", new Blob([new Uint8Array(file.buffer)], { type: file.mimeType }), file.name);
  }
  return form;
};

const upload = async (page: Page, question: string, files: Upload[]) => {
  const response = await page.request.post("/api/ask", {
    multipart: uploadForm({ parentId: "node_root", origin: { question } }, files),
  });
  expect(response.ok()).toBe(true);
  return doneNode(await response.text());
};

test("asset kind, magic bytes and URL normalisation are one routing rule", () => {
  expect(assetKindFromUrl("https://x.example/a.PDF")).toBe("pdf");
  expect(assetKindFromUrl("https://x.example/a.png?x=1#y")).toBe("image");
  expect(assetKindFromUrl("https://x.example/a.svg")).toBe("image");
  expect(assetKindFromUrl("https://x.example/page")).toBeNull();
  expect(assetKindFromUrl("https://x.example/page.html")).toBeNull();

  expect(detectAssetKind(Buffer.from("%PDF-1.7\n"))).toBe("pdf");
  expect(detectAssetKind(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
    "image",
  );
  expect(detectAssetKind(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"))).toBe(
    "image",
  );
  expect(detectAssetKind(Buffer.from("<html>not an asset</html>"))).toBeNull();

  // Scheme, host case, trailing slash and query order collapse to one key.
  expect(normalizeAssetUrl("http://Example.com/a.pdf/?b=2&a=1#frag")).toBe(
    normalizeAssetUrl("https://example.com/a.pdf?a=1&b=2"),
  );

  // An upload's canonical URL is its own endpoint, keyed by the row id.
  const uploaded = uploadAssetUrl("node_1", "asset_1", "image/png", "a b.png");
  expect(uploaded).toBe("/api/nodes/node_1/assets/asset_1.png?name=a%20b.png");
  expect(isUploadAssetUrl(uploaded)).toBe(true);
  expect(assetKindFromUrl(uploaded)).toBe("image");
  expect(assetDisplayName(uploaded)).toBe("a b.png");
  expect(assetHref("node_1", uploaded)).toBe(uploaded);
  expect(assetHref("node_1", uploaded, true)).toBe(`${uploaded}&thumb=1`);

  // A download keeps its source URL and opens through the proxy.
  const source = "https://x.example/a.png";
  expect(isUploadAssetUrl(source)).toBe(false);
  expect(assetHref("node_1", source)).toBe(
    `/api/nodes/node_1/assets?url=${encodeURIComponent(source)}`,
  );
});

test("a PDF URL stores one asset on the node and streams raw bytes", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  const url = assetUrl(provider.url, "/doc.pdf");
  useAssetTool(url);

  const node = await ask(page, "Attach the spec PDF");
  expect(node.attachments).toEqual([url]);

  // Strong DB assertions: node list plus the stored raw bytes and metadata.
  const saved = readNodeRow(node.id);
  expect(JSON.parse(saved?.attachments ?? "[]")).toEqual([url]);
  const assets = readAssets(node.id);
  expect(assets).toHaveLength(1);
  expect(assets[0]).toMatchObject({
    node_id: node.id,
    url,
    kind: "pdf",
    mime: "application/pdf",
    name: "doc.pdf",
    thumb_base64: null,
  });
  expect(Buffer.from(assets[0].data_base64, "base64").toString("utf8")).toContain("%PDF-");

  const raw = await page.request.get(
    `/api/nodes/${node.id}/assets?url=${encodeURIComponent(url)}`,
  );
  expect(raw.status()).toBe(200);
  expect(raw.headers()["content-type"]).toBe("application/pdf");
  expect(raw.headers()["content-disposition"]).toContain("inline");
  expect(await raw.body()).toEqual(Buffer.from(assets[0].data_base64, "base64"));
});

test("dedup is per node: one fetch within a run, no shared pool", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  const url = assetUrl(provider.url, "/asset.png");
  // One run asks for the same URL twice; the second call reuses the stored row.
  provider.setReply((call) => {
    if (isAnswerReviewCall(call)) return { content: REVIEW };
    if (!call.messages.some((message) => message.role === "tool")) {
      return {
        content: "",
        toolCalls: [0, 1].map((index) => ({
          id: `call_${index}`,
          function: { name: "web_search", arguments: JSON.stringify({ query: url }) },
        })),
      };
    }
    return { content: BODY };
  });

  const first = await ask(page, "Attach the diagram twice");
  expect(first.attachments).toEqual([url]);
  expect(provider.assetHits).toEqual(["/asset.png"]);
  const firstAssets = readAssets(first.id);
  expect(firstAssets).toHaveLength(1);
  expect(firstAssets[0]).toMatchObject({
    url,
    kind: "image",
    mime: "image/png",
    name: "asset.png",
  });
  expect(firstAssets[0].thumb_base64).toBeTruthy();
  expect(firstAssets[0].size).toBeGreaterThan(0);

  // Another node gets its own row: the asset pool is not shared across cards.
  const second = await ask(page, "Attach the diagram on a new card");
  expect(second.attachments).toEqual([url]);
  expect(provider.assetHits).toEqual(["/asset.png", "/asset.png"]);
  expect(readAssets(first.id)).toHaveLength(1);
  expect(readAssets(second.id)).toHaveLength(1);

  const thumb = await page.request.get(
    `/api/nodes/${second.id}/assets?url=${encodeURIComponent(url)}&thumb=1`,
  );
  expect(thumb.status()).toBe(200);
  expect(thumb.headers()["content-type"]).toBe("image/webp");
  expect((await thumb.body()).length).toBeGreaterThan(0);
});

test("a page URL falls through to search and stores no asset", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  await connect(page, "search");
  const url = assetUrl(provider.url, "/page");
  useAssetTool(url);

  const node = await ask(page, "Read this page");
  expect(node.attachments).toEqual([]);
  expect(readAssets(node.id)).toEqual([]);
  expect(JSON.parse(readNodeRow(node.id)?.attachments ?? "null")).toEqual([]);
  const search = provider.calls.find((call) => call.maxResults !== undefined);
  expect(search?.messages[0]?.content).toBe(url);
});

test("a fake image content-type is rejected rather than attached", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  const url = assetUrl(provider.url, "/fake.png");
  useAssetTool(url);

  const node = await ask(page, "Attach the fake");
  expect(node.attachments).toEqual([]);
  expect(readAssets(node.id)).toEqual([]);
});

test("an uploaded file is stored under the endpoint URL that serves it", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  provider.setReply((call) => answerReply(call));

  const node = await upload(page, "Read my attachments", [
    { name: "diagram.png", mimeType: "image/png", buffer: PNG_BYTES },
    { name: "spec.pdf", mimeType: "application/pdf", buffer: PDF_BYTES },
  ]);

  expect(node.attachments).toHaveLength(2);
  const [image, pdf] = node.attachments;
  expect(image).toMatch(
    new RegExp(`^/api/nodes/${node.id}/assets/([0-9a-f-]{36})\\.png\\?name=diagram\\.png$`),
  );
  expect(pdf).toMatch(
    new RegExp(`^/api/nodes/${node.id}/assets/([0-9a-f-]{36})\\.pdf\\?name=spec\\.pdf$`),
  );

  // The URL's trailing key must be the stored row id, or the card's href 404s.
  const assets = readAssets(node.id);
  expect(assets).toHaveLength(2);
  const storedImage = assets.find((asset) => asset.url === image);
  const storedPdf = assets.find((asset) => asset.url === pdf);
  expect(storedImage).toMatchObject({
    node_id: node.id,
    kind: "image",
    mime: "image/png",
    name: "diagram.png",
  });
  expect(storedImage?.thumb_base64).toBeTruthy();
  expect(storedPdf).toMatchObject({ kind: "pdf", mime: "application/pdf", name: "spec.pdf" });
  expect(image).toContain(storedImage?.id ?? "missing");
  expect(pdf).toContain(storedPdf?.id ?? "missing");

  const rawImage = await page.request.get(image);
  expect(rawImage.status()).toBe(200);
  expect(rawImage.headers()["content-type"]).toBe("image/png");
  expect(Buffer.from(await rawImage.body())).toEqual(PNG_BYTES);

  const thumb = await page.request.get(`${image}&thumb=1`);
  expect(thumb.status()).toBe(200);
  expect(thumb.headers()["content-type"]).toBe("image/webp");

  const rawPdf = await page.request.get(pdf);
  expect(rawPdf.status()).toBe(200);
  expect(rawPdf.headers()["content-type"]).toBe("application/pdf");
  expect(Buffer.from(await rawPdf.body())).toEqual(PDF_BYTES);
});

test("an unverified upload saves nothing and is rejected before the card exists", async ({
  page,
}) => {
  await signIn(page);
  await connect(page, "model");

  const response = await page.request.post("/api/ask", {
    multipart: uploadForm({ parentId: "node_root", origin: { question: "Attach junk" } }, [
      {
        name: "not-really.png",
        mimeType: "image/png",
        buffer: Buffer.from("<html>junk</html>"),
      },
    ]),
  });
  expect(response.status()).toBe(400);
  expect(await response.json()).toMatchObject({ error: expect.stringContaining("verified") });
  expect(countAssets()).toBe(0);
});

test("a rejected upload says why in the composer, not just the status code", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  await page.goto("/app");

  const source = card(page, "node_root");
  await source.getByTestId("drawer-handle-node_root").click();
  await source.getByTestId("attach-node_root").click();
  const modal = page.getByTestId("attach-dialog-node_root");
  await modal.locator('input[type="file"]').setInputFiles([
    {
      name: "not-really.png",
      mimeType: "image/png",
      buffer: Buffer.from("<html>junk</html>"),
    },
  ]);
  await expect(source.getByTestId("attach-file-node_root-0")).toHaveText(/not-really\.png/);
  await page.getByTestId("attach-done-node_root").click();
  await expect(modal).toHaveCount(0);
  await source.getByTestId("drawer-input-node_root").fill("Read this fake image");
  await source.getByTestId("drawer-input-node_root").press("Enter");

  // The API already explains the rejection; the toast must repeat that reason.
  await expect(page.locator("[data-sonner-toast]")).toContainText(
    "Only verified images and PDFs can be attached.",
  );
  expect(countAssets()).toBe(0);
});

test("a first ask that never starts says why the burrow is empty", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");

  await page.goto("/app");
  await openBurrows(page);
  await page.getByTestId("new-burrow").click();
  await expect(page.getByTestId("new-burrow-dialog")).toBeVisible();
  await page.getByTestId("new-burrow-input").fill("Start with a fake diagram");
  await page.getByTestId("attach-new-burrow").click();
  const modal = page.getByTestId("attach-dialog-new-burrow");
  await expect(modal).toBeVisible();
  await modal.locator('input[type="file"]').setInputFiles([
    {
      name: "not-really.png",
      mimeType: "image/png",
      buffer: Buffer.from("<html>junk</html>"),
    },
  ]);
  await expect(page.getByTestId("attach-file-new-burrow-0")).toHaveText(/not-really\.png/);
  await page.getByTestId("attach-done-new-burrow").click();
  await page.getByTestId("new-burrow-submit").click();

  // The burrow exists; the reason its first answer never started must not vanish.
  await expect(page.locator("[data-sonner-toast]")).toContainText(
    "Only verified images and PDFs can be attached.",
  );
  expect(countAssets()).toBe(0);
});

test("one ask takes at most six files", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");

  const response = await page.request.post("/api/ask", {
    multipart: uploadForm(
      { parentId: "node_root", origin: { question: "Attach all" } },
      Array.from({ length: 7 }, (_, index) => ({
        name: `file-${index}.png`,
        mimeType: "image/png",
        buffer: PNG_BYTES,
      })),
    ),
  });
  expect(response.status()).toBe(400);
  expect(countAssets()).toBe(0);
});

test("deleting the card deletes its uploaded assets", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  const node = await upload(page, "Attach one diagram", [
    { name: "diagram.png", mimeType: "image/png", buffer: PNG_BYTES },
  ]);
  expect(countAssets()).toBe(1);
  expect((await page.request.get(node.attachments[0])).status()).toBe(200);

  expect((await page.request.delete(`/api/nodes/${node.id}`)).ok()).toBe(true);

  // Node-scoped lifecycle: the bytes die with the card.
  expect(countAssets()).toBe(0);
  expect(readAssets(node.id)).toEqual([]);
  expect((await page.request.get(node.attachments[0])).status()).toBe(404);
});

test("a retry keeps uploaded attachments without storing them twice", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  const node = await upload(page, "Attach one diagram", [
    { name: "diagram.png", mimeType: "image/png", buffer: PNG_BYTES },
  ]);
  provider.setReply((call) => answerReply(call));

  // Retry reuses the row and never re-sends files.
  const retried = doneNode(
    await (
      await page.request.post("/api/ask", {
        data: { nodeId: node.id, origin: { question: "Attach one diagram" } },
      })
    ).text(),
  );
  expect(retried.attachments).toEqual(node.attachments);
  expect(countAssets()).toBe(1);
});

test("the card shows both attachment kinds and opens the raw route", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  const image = assetUrl(provider.url, "/asset.png");
  const pdf = assetUrl(provider.url, "/doc.pdf");
  provider.setReply((call) => {
    if (isAnswerReviewCall(call)) return { content: REVIEW };
    if (call.maxResults !== undefined) return { content: "Page evidence" };
    if (!call.messages.some((message) => message.role === "tool")) {
      return {
        content: "",
        toolCalls: [image, pdf].map((url, index) => ({
          id: `call_${index}`,
          function: { name: "web_search", arguments: JSON.stringify({ query: url }) },
        })),
      };
    }
    return { content: BODY };
  });

  const node = await ask(page, "Attach the diagram and spec");
  expect(node.attachments).toEqual([image, pdf]);
  expect(readAssets(node.id).map((asset) => asset.kind)).toEqual(["image", "pdf"]);

  // Center the new card so its full row is in frame for the screenshot.
  await page.request.patch(`/api/burrows/${fixtureBurrow.id}`, {
    data: {
      viewport: {
        x: 60 - node.position.x * 0.8,
        y: 140 - node.position.y * 0.8,
        zoom: 0.8,
      },
    },
  });
  await page.goto("/app");
  const target = card(page, node.id);
  await expect(target).toContainText("Attach the diagram and spec");
  const row = target.getByTestId(`attachments-${node.id}`);
  await expect(row).toBeVisible();
  await expect(row).toHaveCSS("overflow-x", "auto");
  await expect(row).toHaveCSS("flex-wrap", "nowrap");
  await expect(target.getByTestId(`attachment-thumb-${node.id}-0`)).toBeVisible();
  await expect(target.getByTestId(`attachment-pdf-${node.id}-1`)).toBeVisible();
  await expect(row).toContainText("asset.png");
  await expect(row).toContainText("doc.pdf");

  await expect(page).toHaveScreenshot("attachments-card.png", { animations: "disabled" });

  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    target.getByTestId(`attachment-${node.id}-0`).click(),
  ]);
  await popup.waitForLoadState();
  expect(popup.url()).toContain(`/api/nodes/${node.id}/assets?url=`);
  expect(new URL(popup.url()).searchParams.get("url")).toBe(image);
});

test("the composer uploads from the modal and the card serves the result", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  provider.setReply((call) => answerReply(call));

  await page.goto("/app");
  const source = card(page, "node_root");
  await expect(source).toBeVisible();
  await source.getByTestId("drawer-handle-node_root").click();
  await source.getByTestId("attach-node_root").click();

  const modal = page.getByTestId("attach-dialog-node_root");
  await expect(modal).toBeVisible();
  await modal.locator('input[type="file"]').setInputFiles([
    { name: "diagram.png", mimeType: "image/png", buffer: PNG_BYTES },
    { name: "spec.pdf", mimeType: "application/pdf", buffer: PDF_BYTES },
  ]);
  await expect(source.getByTestId("attach-file-node_root-0")).toHaveText(/diagram\.png/);
  await expect(source.getByTestId("attach-file-node_root-1")).toHaveText(/spec\.pdf/);
  await expect(modal.locator(".filepond--item")).toHaveCount(2);
  // Let FilePond finish its height animation before the full-screen shot.
  await page.waitForTimeout(400);
  // Whole viewport, both viewports: the shell and the dialog together.
  await expect(page).toHaveScreenshot("upload-modal.png", { animations: "disabled" });

  // Closing and reopening keeps the selection: the picker is seeded per mount.
  await page.getByTestId("attach-done-node_root").click();
  await expect(modal).toHaveCount(0);
  await source.getByTestId("attach-node_root").click();
  await expect(
    page.getByTestId("attach-dialog-node_root").locator(".filepond--item"),
  ).toHaveCount(2);
  await page.getByTestId("attach-done-node_root").click();
  await expect(page.getByTestId("attach-dialog-node_root")).toHaveCount(0);

  await source.getByTestId("drawer-input-node_root").fill("What do these files say?");
  await source.getByTestId("drawer-input-node_root").press("Enter");

  const target = page.locator("[data-card-id]").filter({ hasText: "What do these files say?" });
  await expect(target).toHaveAttribute("data-status", "answered", { timeout: 15_000 });
  const id = (await target.getAttribute("data-card-id")) ?? "";
  await expect(target.getByTestId(`attachments-${id}`)).toContainText("diagram.png");
  await expect(target.getByTestId(`attachment-thumb-${id}-0`)).toBeVisible();
  await expect(target.getByTestId(`attachment-pdf-${id}-1`)).toBeVisible();
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("uploaded-card.png", { animations: "disabled" });

  // The strip's href is the upload's canonical URL and serves the stored bytes.
  const href = await target.getByTestId(`attachment-${id}-0`).getAttribute("href");
  expect(href).toBeTruthy();
  const raw = await page.request.get(href ?? "");
  expect(raw.status()).toBe(200);
  expect(raw.headers()["content-type"]).toBe("image/png");
  expect(Buffer.from(await raw.body())).toEqual(PNG_BYTES);
  expect(readAssets(id)).toHaveLength(2);
});

test("the initial composer attaches files before the burrow exists", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  provider.setReply((call) => answerReply(call));

  await page.goto("/app");
  await openBurrows(page);
  await page.getByTestId("new-burrow").click();
  await expect(page.getByTestId("new-burrow-dialog")).toBeVisible();
  await page.getByTestId("new-burrow-input").fill("Start with a diagram");
  await page.getByTestId("attach-new-burrow").click();

  const modal = page.getByTestId("attach-dialog-new-burrow");
  await expect(modal).toBeVisible();
  await modal.locator('input[type="file"]').setInputFiles([
    { name: "diagram.png", mimeType: "image/png", buffer: PNG_BYTES },
  ]);
  await expect(page.getByTestId("attach-file-new-burrow-0")).toHaveText(/diagram\.png/);

  // The picker portals outside the composer; the composer must survive it.
  await page.getByTestId("attach-done-new-burrow").click();
  await expect(modal).toHaveCount(0);
  await expect(page.getByTestId("new-burrow-dialog")).toBeVisible();

  await page.getByTestId("new-burrow-submit").click();
  await expect(page.getByTestId("new-burrow-dialog")).toHaveCount(0);

  const target = page.locator("[data-card-id]").filter({ hasText: "Start with a diagram" });
  await expect(target).toHaveAttribute("data-status", "answered", { timeout: 15_000 });
  const id = (await target.getAttribute("data-card-id")) ?? "";
  await expect(target.getByTestId(`attachments-${id}`)).toContainText("diagram.png");

  const href = await target.getByTestId(`attachment-${id}-0`).getAttribute("href");
  expect(href).toMatch(
    new RegExp(`^/api/nodes/${id}/assets/[0-9a-f-]{36}\\.png\\?name=diagram\\.png$`),
  );
  const raw = await page.request.get(href ?? "");
  expect(raw.status()).toBe(200);
  expect(Buffer.from(await raw.body())).toEqual(PNG_BYTES);
});

// Same flows on a phone-sized viewport with touch input.
const { defaultBrowserType: _browser, ...iphone13 } = devices["iPhone 13"];

test.describe("mobile attachments", () => {
  test.use(iphone13);

  test("the picker and the uploaded strip fit a phone", async ({ page }) => {
    await signIn(page);
    await connect(page, "model");
    provider.setReply((call) => answerReply(call));
    await page.goto("/app");
    await expect(page.locator(".react-flow__node")).toHaveCount(4);

    const source = card(page, "node_root");
    await source.locator('[data-testid^="drawer-handle-"]').tap();
    await source.getByTestId("attach-node_root").tap();

    const modal = page.getByTestId("attach-dialog-node_root");
    await expect(modal).toBeVisible();
    await modal.locator('input[type="file"]').setInputFiles([
      { name: "diagram.png", mimeType: "image/png", buffer: PNG_BYTES },
      { name: "spec.pdf", mimeType: "application/pdf", buffer: PDF_BYTES },
    ]);
    await expect(modal.locator(".filepond--item")).toHaveCount(2);
    await page.waitForTimeout(400);
    await expect(page).toHaveScreenshot("upload-modal-mobile.png", { animations: "disabled" });

    await page.getByTestId("attach-done-node_root").tap();
    const input = source.getByTestId("drawer-input-node_root");
    await input.fill("What do these files say on mobile?");
    // Return is a newline on touch; Send is the submit.
    await source.getByTestId("drawer-send-node_root").tap();

    const target = page
      .locator("[data-card-id]")
      .filter({ hasText: "What do these files say on mobile?" });
    await expect(target).toHaveAttribute("data-status", "answered", { timeout: 20_000 });
    const id = (await target.getAttribute("data-card-id")) ?? "";
    await expect(target.getByTestId(`attachment-thumb-${id}-0`)).toBeVisible();
    await expect(target.getByTestId(`attachment-pdf-${id}-1`)).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page).toHaveScreenshot("uploaded-card-mobile.png", { animations: "disabled" });
  });
});
