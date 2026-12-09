import { devices, expect, test, type Page } from "@playwright/test";
import { readAssets, resetDemoBurrow } from "./db.ts";
import { card, open, signIn } from "./helpers.ts";
import {
  isAnswerReviewCall,
  isProviderVerifyCall,
  startMockProvider,
  PROVIDER_VERIFY_REPLY,
  type MockProvider,
} from "./mock-provider.ts";

const BODY = "The drawing is attached to this card.";
const REVIEW = JSON.stringify({
  title: "A sketched idea",
  followups: ["What does the sketch show?", "What comes next?"],
  blockingIssues: [],
  minorIssues: [],
  revisionSummary: "",
});

let provider: MockProvider;

test.beforeAll(async () => {
  provider = await startMockProvider({ latencyMs: 0 });
});

test.afterAll(() => provider.close());

test.beforeEach(() => {
  resetDemoBurrow();
  provider.reset();
  provider.setReply((call) => {
    if (isProviderVerifyCall(call)) return PROVIDER_VERIFY_REPLY;
    if (isAnswerReviewCall(call)) return { content: REVIEW };
    return { content: BODY };
  });
});

const connect = async (page: Page) => {
  const response = await page.request.post("/api/settings/model", {
    data: { baseUrl: provider.url, model: "mock/model", apiKey: "sk-draw-test" },
  });
  expect(response.ok()).toBe(true);
};

const scribble = async (page: Page) => {
  await page.getByTestId("tools.draw").click();
  const canvas = page.locator('[data-testid="drawing-canvas"] .tl-canvas');
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("no drawing canvas");

  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(150);
};

test("draw opens lazily, exports a JPEG upload, and holds no sketch after close", async ({
  page,
}) => {
  await signIn(page);
  await connect(page);
  await page.goto("/app");

  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));

  const source = card(page, "node_root");
  await source.getByTestId("drawer-handle-node_root").click();
  expect(requests.some((url) => url.includes("drawing-dialog"))).toBe(false);

  await source.getByTestId("draw-node_root").click();
  await expect(page.getByTestId("drawing-dialog")).toBeVisible();
  await expect(page.getByTestId("drawing-undo")).toBeVisible();
  await expect(page.getByTestId("drawing-copy")).toBeVisible();
  await expect(page.getByTestId("tools.select")).toBeVisible();
  await expect(page.getByTestId("tools.arrow")).toBeVisible();
  await expect(page.getByTestId("tools.line")).toBeVisible();
  await expect(page.getByTestId("tools.rectangle")).toBeVisible();
  await expect(page.getByTestId("tools.diamond")).toBeVisible();
  await expect(page.getByTestId("style.panel")).toBeVisible();
  await expect
    .poll(() => requests.some((url) => url.includes("drawing-dialog")))
    .toBe(true);
  await expect(page).toHaveScreenshot("drawing-empty.png", {
    animations: "disabled",
  });

  await scribble(page);
  await expect(page).toHaveScreenshot("drawing-scribble.png", {
    animations: "disabled",
  });
  await page.getByTestId("drawing-add").click();
  await expect(page.getByTestId("drawing-dialog")).toBeHidden();

  const chip = source.getByTestId("attach-file-node_root-0");
  await expect(chip).toHaveText(/drawing-\d+\.jpg/);

  // Reopening starts from a blank canvas: no sketch survived the close.
  await source.getByTestId("draw-node_root").click();
  await expect(page.getByTestId("drawing-dialog")).toBeVisible();
  await page.getByTestId("drawing-add").click();
  await expect(page.getByTestId("drawing-error")).toContainText("Draw something first.");
  await page.getByTestId("drawing-cancel").click();
  await expect(page.getByTestId("drawing-dialog")).toHaveCount(0);

  const storage = await page.evaluate(() => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
  }));
  expect(storage.local.filter((key) => /tldraw|drawing/i.test(key))).toEqual([]);
  expect(storage.session.filter((key) => /tldraw|drawing/i.test(key))).toEqual([]);

  await source.getByTestId("drawer-input-node_root").fill("What does the drawing show?");
  await source.getByTestId("drawer-input-node_root").press("Enter");

  const target = page.locator("[data-card-id]").filter({ hasText: "What does the drawing show?" });
  await expect(target).toHaveAttribute("data-status", "answered", { timeout: 15_000 });
  const id = (await target.getAttribute("data-card-id")) ?? "";
  const href = await target.getByTestId(`attachment-${id}-0`).getAttribute("href");
  expect(href).toBeTruthy();

  const raw = await page.request.get(href ?? "");
  expect(raw.status()).toBe(200);
  expect(raw.headers()["content-type"]).toBe("image/jpeg");
  const bytes = Buffer.from(await raw.body());
  expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  expect(bytes.length).toBeGreaterThan(100);

  const saved = readAssets(id);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ kind: "image", mime: "image/jpeg" });
  expect(saved[0].name).toMatch(/^drawing-\d+\.jpg$/);
});

const { defaultBrowserType: _browser, ...iphone13 } = devices["iPhone 13"];

test.describe("mobile", () => {
  test.use(iphone13);

  test("drawing modal matches on a phone", async ({ page }) => {
    await open(page);
    const source = card(page, "node_root");
    await source.getByTestId("drawer-handle-node_root").tap();
    await source.getByTestId("draw-node_root").tap();

    await expect(page.getByTestId("drawing-dialog")).toBeVisible();
    await expect(page.getByTestId("drawing-undo")).toBeVisible();
    await expect(page.getByTestId("drawing-copy")).toBeVisible();
    await expect(page.locator('[data-testid="drawing-canvas"] .tl-canvas')).toBeVisible();
    await expect(page).toHaveScreenshot("drawing-empty-mobile.png", {
      animations: "disabled",
    });

    await scribble(page);
    await expect(page).toHaveScreenshot("drawing-scribble-mobile.png", {
      animations: "disabled",
    });
  });
});
