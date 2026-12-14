import { devices, expect, test, type Page } from "@playwright/test";
import { fixtureBurrow, fixtureNodes } from "./fixtures.ts";
import { readSpans, readTraces, resetDemoBurrow } from "./db.ts";
import {
  ask,
  baseCount,
  burrowNodes,
  card,
  cards,
  drag,
  head,
  jump,
  mutatedCards,
  open,
  openDrawer,
  openPassageAsk,
  rootId,
  selectPassage,
  signIn,
  watchCards,
} from "./helpers.ts";

const settle = (page: Page) => page.waitForTimeout(350);

test.beforeEach(() => resetDemoBurrow());

test("meta lands early, tokens grow, and the header never leaks", async ({ page }) => {
  await open(page);
  const card = await ask(page, "zztitle what is additive increase?");
  await watchCards(page);
  await expect(card).toHaveAttribute("data-status", "pending");

  // The critic's title lands before the body; the question's placeholder changes.
  await expect(card.getByRole("heading", { level: 3 })).toHaveText("Congestion signals");
  const text = await card.innerText();
  expect(text).not.toContain("TITLE:");
  expect(text).not.toContain("SOURCES:");
  expect(text).not.toContain("FOLLOWUPS:");

  const body = card.locator('[data-testid^="body-"] .db-markdown');
  await expect(body).not.toHaveText("", { timeout: 5000 });
  const first = (await body.innerText()).trim();
  await page.waitForTimeout(150);
  const second = (await body.innerText()).trim();
  expect(first.length).toBeGreaterThan(0);
  expect(second.length).toBeGreaterThan(first.length);

  await expect(card).toHaveAttribute("data-status", "answered", { timeout: 15000 });
  await expect(card.getByText("Why double per RTT?")).toBeVisible();

  // Streaming repaints the answering card only; the other cards stay untouched.
  const streamed = (await card.getAttribute("data-testid"))!.replace("card-", "");
  expect(await mutatedCards(page)).toEqual([streamed]);

  // The trace is the source of truth: one ok run with the expected operation tree.
  const [run] = readTraces(streamed);
  expect(run).toMatchObject({ name: "answer", trigger: "ask", status: "ok" });
  expect(JSON.parse(run.attrs_json)).toMatchObject({
    prediction: false,
    attachments: 0,
    promptVersion: "18",
    promptHash: expect.stringMatching(/^[0-9a-f]{16}$/),
  });
  const names = readSpans(run.trace_id).map((span) => span.name);
  expect(names).toEqual(
    expect.arrayContaining([
      "model.call",
      "model.attempt",
      "graph.generate",
      "graph.check",
      "graph.review",
      "graph.deliver",
    ]),
  );
});

test("progress lines show work, then clear when text streams", async ({ page }) => {
  await open(page);
  const card = await ask(page, "What is additive increase?");
  const lines = card.locator('[data-testid^="progress-"]');

  await expect(lines).toContainText("Writing the card");

  // Tokens clear the progress list while the card is still pending.
  await expect(lines).toHaveCount(0, { timeout: 15000 });
  await expect(card).toHaveAttribute("data-status", "answered", { timeout: 15000 });
});

test("failed card shows reason and retry recovers same node", async ({ page }) => {
  await open(page);
  // The fake model fails the first summarize for an ask carrying this marker, so
  // the server's real error path runs, then recovers on retry.
  const card = await ask(page, "Does zzfail break?");
  await expect(card).toHaveAttribute("data-status", "failed", { timeout: 5000 });
  await expect(card.getByText("Failed: Model timed out")).toBeVisible();

  await card.locator('[data-testid^="retry-"]').click();
  await expect(card).toHaveAttribute("data-status", "answered", { timeout: 5000 });
  await expect(page.locator(".react-flow__node")).toHaveCount(baseCount + 1);

  // A retry is a new trace linked to the failed one, not a rewrite of it.
  const nodeId = (await card.getAttribute("data-testid"))!.replace("card-", "");
  const runs = readTraces(nodeId);
  expect(runs).toHaveLength(2);
  expect(runs[0].status).toBe("error");
  expect(runs[1]).toMatchObject({
    trigger: "retry",
    status: "ok",
    parent_trace_id: runs[0].trace_id,
    link_kind: "retry",
  });
});

test("an empty provider reply shows the reason on the card", async ({ page }) => {
  await open(page);
  const card = await ask(page, "Does zzemptyreply break?");
  await expect(card).toHaveAttribute("data-status", "failed", { timeout: 5000 });
  await expect(card.getByText("Failed: Model returned an empty reply")).toBeVisible();
});

test("stop keeps partial text, hides retry, and survives reload", async ({ page }) => {
  const title = `zzstop ${Date.now()}`;
  await open(page);
  const card = await ask(page, title);
  await expect(card).toHaveAttribute("data-status", "pending");
  // Let a few tokens land so there is partial text to keep.
  await expect(card.locator('[data-testid^="body-"] .db-markdown')).not.toHaveText("", {
    timeout: 5000,
  });

  await card.locator('[data-testid^="stop-"]').click();
  await expect(card).toHaveAttribute("data-status", "stopped");
  const partial = (await card.locator('[data-testid^="body-"] .db-markdown').innerText()).trim();
  expect(partial.length).toBeGreaterThan(0);
  await expect(card.locator('[data-testid^="retry-"]')).toHaveCount(0);
  await expect(await openDrawer(card)).toBeVisible();

  await page.reload();
  const reloaded = page.locator('[data-testid^="card-"]').filter({ hasText: title }).first();
  await expect(reloaded).toHaveAttribute("data-status", "stopped", { timeout: 10000 });
  await expect(reloaded.locator('[data-testid^="body-"] .db-markdown')).toContainText(
    partial.slice(0, 24),
  );
});

test("a stop that cannot reach the server says so", async ({ page }) => {
  await open(page);
  const card = await ask(page, "zzslow please stop");
  await expect(card).toHaveAttribute("data-status", "pending");

  await page.route("**/api/nodes/*/cancel", (route) => route.abort());
  await card.locator('[data-testid^="stop-"]').click();

  await expect(page.locator("[data-sonner-toast]")).toContainText("Could not stop this card.");
});

test("stopping freezes the body on what had already arrived", async ({ page }) => {
  await open(page);
  const card = await ask(page, "What is additive increase?");
  await expect(card).toHaveAttribute("data-status", "pending");

  // Stop lands whenever it can: the card's entrance animation means a click may
  // arrive after the first tokens. Whatever arrived so far must stay, and the
  // prompt is presentation, not body text, so it never counts as an answer.
  await card.locator('[data-testid^="stop-"]').click();
  await expect(card).toHaveAttribute("data-status", "stopped");
  await expect(card.locator('[data-testid^="prompt-"]')).toContainText("What is additive increase?");

  const frozenBody = await card.locator(".db-markdown").innerText();
  await page.waitForTimeout(1000);
  expect(await card.locator(".db-markdown").innerText()).toBe(frozenBody);
});

test("reloading during research reattaches and finishes", async ({ page }) => {
  const title = `zzresume ${Date.now()}`;
  await open(page);
  const card = await ask(page, title);
  await expect(card).toHaveAttribute("data-status", "pending");

  const streams: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/nodes/") && request.url().includes("/stream")) {
      streams.push(request.url());
    }
  });

  // The run keeps going server-side; the new page reattaches to it.
  await page.reload();
  const reloaded = page.locator('[data-testid^="card-"]').filter({ hasText: title }).first();
  await expect(reloaded).toHaveAttribute("data-status", /pending|answered/, { timeout: 5000 });
  await expect(reloaded).toHaveAttribute("data-status", "answered", { timeout: 15000 });
  await expect(page.locator(".react-flow__node")).toHaveCount(baseCount + 1);

  // Reattach is a GET on the node, never a second /ask.
  expect(streams).toHaveLength(1);
});

test("a dropped stream reattaches instead of failing the card", async ({ page }) => {
  // Sever the client's POST stream once the pending row is in hand. The server
  // run keeps going, like a flaky mobile network would leave it.
  await page.addInitScript(() => {
    const realFetch = window.fetch.bind(window);
    let armed = true;
    window.fetch = async (input, init) => {
      const response = await realFetch(input, init);
      const url = input instanceof Request ? input.url : String(input);
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (!armed || method !== "POST" || !url.includes("/api/ask") || !response.body)
        return response;
      armed = false;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pendingSeen = false;
      let dropNextPull = false;
      const dropped = new ReadableStream({
        async pull(controller) {
          // The pending frame has been handled client-side; now drop the wire.
          if (dropNextPull) {
            await reader.cancel().catch(() => undefined);
            controller.error(new TypeError("network connection lost"));
            return;
          }
          const { value, done } = await reader.read();
          if (done) return controller.close();
          controller.enqueue(value);
          pendingSeen ||= decoder.decode(value, { stream: true }).includes("node.pending");
          dropNextPull = pendingSeen;
        },
      });
      return new Response(dropped, {
        status: response.status,
        headers: {
          "content-type": response.headers.get("content-type") ?? "text/event-stream",
        },
      });
    };
  });

  await open(page);
  const streams: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET" && request.url().includes("/stream")) streams.push(request.url());
  });

  const target = await ask(page, "zzslow survive a dropped stream");
  await expect(target).toHaveAttribute("data-status", "pending");

  // The dropped stream is retried, not failed: the run finishes and the card
  // shows its answer with no error state.
  await expect(target).toHaveAttribute("data-status", "answered", { timeout: 15000 });
  await expect(target.getByText("Connection lost")).toHaveCount(0);
  expect(streams).toHaveLength(1);
});

test("returning to a burrow mid-answer shows the stored answer", async ({ page }) => {
  await open(page);
  const created = await ask(page, "zzslow show generation");
  const id = (await created.getAttribute("data-testid"))!.replace("card-", "");
  const body = card(page, id).locator('[data-testid^="body-"] .db-markdown');
  await expect(body).not.toHaveText("", { timeout: 5000 });

  // Leave while tokens are still arriving; the run finishes server-side.
  await page.getByTestId("burrow-row-burrow_second").click();
  await expect(page.getByTestId("empty-canvas")).toBeVisible();
  await expect
    .poll(async () => (await burrowNodes(page)).find((node) => node.id === id)?.status, {
      timeout: 20000,
    })
    .toBe("answered");
  const stored = (await burrowNodes(page)).find((node) => node.id === id)!;

  await page.getByTestId("burrow-row-burrow_fixture").click();
  await expect(card(page, id)).toHaveAttribute("data-status", "answered");
  const returned = card(page, id).locator('[data-testid^="body-"] .db-markdown');
  await expect(returned).toContainText(stored.markdown.trim().slice(-30));
});

test("an interrupted answer shows why and offers retry", async ({ page }) => {
  await signIn(page);
  const interruptedNode = {
    ...fixtureNodes[1],
    status: "stopped" as const,
    error: "The server restarted before this card finished.",
  };
  await page.route(`**/api/burrows/${fixtureBurrow.id}`, (route) =>
    route.fulfill({ json: { burrow: fixtureBurrow, nodes: [fixtureNodes[0], interruptedNode] } }),
  );
  await page.goto("/app");

  const interruptedCard = card(page, interruptedNode.id);
  await expect(interruptedCard).toHaveAttribute("data-status", "stopped");
  await expect(interruptedCard).toContainText(
    "Stopped: The server restarted before this card finished.",
  );
  await expect(interruptedCard.locator('[data-testid^="retry-"]')).toBeVisible();
});

test("load failure offers retry", async ({ page }) => {
  await signIn(page);
  let failing = true;
  await page.route(`**/api/burrows/${fixtureBurrow.id}`, (route) =>
    failing
      ? route.fulfill({ status: 500, body: "boom" })
      : route.fulfill({ json: { burrow: fixtureBurrow, nodes: fixtureNodes } }),
  );
  await page.goto("/app");

  await expect(page.getByText("Couldn't load the burrow.")).toBeVisible();
  await expect(page).toHaveScreenshot("load-error.png");

  failing = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(baseCount);
});

test("a follow-up that never starts says so", async ({ page }) => {
  await open(page);
  await page.route("**/api/ask", (route) => route.fulfill({ status: 500, body: "boom" }));

  const input = await openDrawer(card(page, rootId));
  await input.fill("Does this survive a server error?");
  await page.getByTestId(`drawer-send-${rootId}`).click();

  await expect(page.locator("[data-sonner-toast]")).toContainText("Could not start this card");
  await expect(cards(page)).toHaveCount(baseCount);
});

test("a follow-up chip fills the drawer, then submits a child", async ({ page }) => {
  await open(page);
  const parent = await ask(page, "Why does slow start double?");
  await expect(parent).toHaveAttribute("data-status", "answered", { timeout: 10000 });
  const parentId = (await parent.getAttribute("data-testid"))!.replace("card-", "");

  const chip = parent.locator('[data-testid^="chip-"]').first();
  const label = (await chip.innerText()).trim();
  await chip.click();

  const input = parent.locator('[data-testid^="drawer-input-"]');
  await expect(input).toHaveValue(label);
  await expect(page.locator(".react-flow__node")).toHaveCount(baseCount + 1);

  await parent.getByTestId(`drawer-send-${parentId}`).click();

  await expect(page.locator(".react-flow__node")).toHaveCount(baseCount + 2);
  const child = page.locator('[data-testid^="card-"]').last();
  await expect(child).toHaveAttribute("data-status", "answered", { timeout: 10000 });
  const childId = (await child.getAttribute("data-testid"))!.replace("card-", "");
  expect(childId).not.toBe(parentId);
  await expect(input).toHaveValue("");

  const created = (await burrowNodes(page)).find((node) => node.id === childId);
  expect(created?.parentId).toBe(parentId);
  expect(created?.origin.question).toBe(label);
});

test("Return adds a newline in the card drawer; Send submits", async ({ page }) => {
  await open(page);
  const input = await openDrawer(card(page, rootId));
  await input.fill("First line");
  await input.press("Enter");
  await input.type("Second line");
  await expect(input).toHaveValue("First line\nSecond line");
  await expect(cards(page)).toHaveCount(baseCount);

  await page.getByTestId(`drawer-send-${rootId}`).click();
  await expect(cards(page)).toHaveCount(baseCount + 1);
});

test("Return adds a newline in the selection popover; Ask submits", async ({ page }) => {
  await open(page);
  await selectPassage(page, rootId);
  await openPassageAsk(page);

  const input = page.getByTestId("ask-input");
  await input.fill("First line");
  await input.press("Enter");
  await input.type("Second line");
  await expect(input).toHaveValue("First line\nSecond line");
  await expect(cards(page)).toHaveCount(baseCount);

  await page.getByTestId("ask-submit").click();
  await expect(cards(page)).toHaveCount(baseCount + 1);
});

test("the selection popover border beam is visible and loops", async ({ page }) => {
  await open(page);
  await selectPassage(page, rootId);
  await openPassageAsk(page);

  const runner = page.getByTestId("ask-popover").locator(".db-border-beam-runner");
  await expect(runner).toBeVisible();
  const shape = await runner.evaluate((element) => ({
    borderWidth: Number.parseFloat(getComputedStyle(element.parentElement!).borderWidth),
    animation: getComputedStyle(element).animationName,
  }));
  // A 1px beam disappears at video scale; the popover uses a visible 3px arc.
  expect(shape.borderWidth).toBeGreaterThanOrEqual(3);
  expect(shape.animation).toBe("border-beam");

  const first = await runner.boundingBox();
  await page.waitForTimeout(600);
  const second = await runner.boundingBox();
  if (!first || !second) throw new Error("beam left the popover");
  expect(Math.abs(first.x - second.x) + Math.abs(first.y - second.y)).toBeGreaterThan(1);
});

test("follow-up drawer sits below the card, body stays readable", async ({ page }) => {
  await open(page);
  const card = await ask(page, "Why does slow start double?");
  await expect(card).toHaveAttribute("data-status", "answered", { timeout: 10000 });

  const body = card.locator('[data-slot="card-content"]');
  const bodyHeight = await body.evaluate((element) => element.clientHeight);
  expect(bodyHeight).toBeGreaterThan(100);

  const cardBox = await card.boundingBox();
  const handleBox = await card.locator('[data-testid^="drawer-handle-"]').boundingBox();
  if (!cardBox || !handleBox) throw new Error("missing box");
  expect(handleBox.y).toBeGreaterThanOrEqual(cardBox.y + cardBox.height);

  await openDrawer(card);
  await settle(page);
  const inputBox = await card.locator('[data-testid^="drawer-input-"]').boundingBox();
  if (!inputBox) throw new Error("missing input box");
  expect(inputBox.y).toBeGreaterThanOrEqual(cardBox.y + cardBox.height);
  expect(await body.evaluate((element) => element.clientHeight)).toBe(bodyHeight);
});

test("selecting text asks a preset child", async ({ page }) => {
  await open(page);
  const body = page.getByTestId(`card-${rootId}`).locator('[data-slot="card-content"]');
  const paragraph = body.locator("p").first();
  const box = await paragraph.boundingBox();
  if (!box) throw new Error("no body");

  await page.mouse.move(box.x + 2, box.y + 4);
  await page.mouse.down();
  await page.mouse.move(box.x + 130, box.y + 4, { steps: 8 });
  await page.mouse.up();

  await expect(page.getByTestId("ask-popover")).toHaveCount(0);
  await expect(page.getByTestId("selection-ask")).toBeVisible();
  await page.getByTestId("selection-ask").click();
  await expect(page.getByTestId("ask-popover")).toBeVisible();
  await page.getByTestId("ask-input").fill("What does the window do?");
  await page.getByTestId("ask-popover").getByRole("button", { name: /Go deeper/ }).click();

  await expect(page.locator(".react-flow__node")).toHaveCount(baseCount + 1);
  const card = page.locator('[data-testid^="card-"]').last();
  await expect(card).toHaveAttribute("data-status", "answered", { timeout: 10000 });
});

test("double-clicking a word shows the ask step", async ({ page }) => {
  await open(page);
  const paragraph = card(page, rootId)
    .locator('[data-slot="card-content"] p')
    .first();
  const box = await paragraph.boundingBox();
  if (!box) throw new Error("no body");

  // The word selection is applied by the mouseup default action, so the pill
  // must appear after the browser has finalized the range.
  await page.mouse.dblclick(box.x + 24, box.y + 6);
  const pill = page.getByTestId("selection-ask");
  await expect(pill).toBeVisible();
  await expect(page.getByTestId("ask-popover")).toHaveCount(0);

  // The confirm step sits below the highlight: that is the band the OS
  // selection menu never takes, on every device.
  const rect = await page.evaluate(() => {
    const range = window.getSelection()?.getRangeAt(0);
    const box = range?.getBoundingClientRect();
    return box ? { bottom: box.bottom, left: box.left, right: box.right } : null;
  });
  if (!rect) throw new Error("no selection");
  const pillBox = await pill.boundingBox();
  if (!pillBox) throw new Error("no pill");
  expect(pillBox.y).toBeGreaterThanOrEqual(rect.bottom);
  // Centered on the highlight, so the two boxes overlap horizontally.
  expect(pillBox.x).toBeLessThan(rect.right);
  expect(pillBox.x + pillBox.width).toBeGreaterThan(rect.left);
});

test("a mouse drag shows the ask step on release, not on pause", async ({ page }) => {
  await open(page);
  const body = page.getByTestId(`card-${rootId}`).locator('[data-slot="card-content"]');
  const box = await body.locator("p").first().boundingBox();
  if (!box) throw new Error("no body");

  await page.mouse.move(box.x + 2, box.y + 4);
  await page.mouse.down();
  await page.mouse.move(box.x + 130, box.y + 4, { steps: 8 });
  // Holding still mid-drag must not open the popover or the ask step.
  await page.waitForTimeout(600);
  await expect(page.getByTestId("ask-popover")).toHaveCount(0);
  await expect(page.getByTestId("selection-ask")).toHaveCount(0);

  await page.mouse.up();
  await expect(page.getByTestId("selection-ask")).toBeVisible();
  await expect(page.getByTestId("ask-popover")).toHaveCount(0);
  await page.getByTestId("selection-ask").click();
  await expect(page.getByTestId("ask-popover")).toBeVisible();
});

test("stable answered card", async ({ page }) => {
  await open(page);
  const card = await ask(page, "What is CUBIC?");
  await expect(card).toHaveAttribute("data-status", "answered", { timeout: 10000 });
  await openDrawer(card);
  await settle(page);
  // Settling must not drop the edge layer: one edge per non-root card.
  await expect(page.locator(".react-flow__edge")).toHaveCount(baseCount);
  await expect(page).toHaveScreenshot("answered-card.png");
});

test("reload keeps answered cards and does not reattach", async ({ page }) => {
  await open(page);
  const card = await ask(page, "What is congestion avoidance?");
  await expect(card).toHaveAttribute("data-status", "answered", { timeout: 15000 });

  const streams: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/nodes/") && request.url().includes("/stream")) {
      streams.push(request.url());
    }
  });

  await page.reload();
  await expect(page.getByTestId("burrow-title")).toHaveText(fixtureBurrow.title);
  await expect(
    page.getByRole("heading", { name: "What is congestion avoidance?" }).first(),
  ).toBeVisible();
  expect(await page.locator(".react-flow__node").count()).toBe(baseCount + 1);

  await page.waitForTimeout(300);
  expect(streams).toEqual([]);
});

const { defaultBrowserType: _browser, ...iphone13 } = devices["iPhone 13"];

test("a card dragged mid-stream keeps its place when the answer lands", async ({ page }) => {
  await open(page);
  const card = await ask(page, "What is additive increase?");
  await expect(card).toHaveAttribute("data-status", "pending");
  const id = (await card.getAttribute("data-testid"))!.replace("card-", "");
  // The server row is the source of truth for placement; a reload reads it back.
  const position = async () =>
    (await burrowNodes(page)).find((node) => node.id === id)!.position;

  // Let the focus camera settle before measuring the drag handle.
  await page.waitForTimeout(400);
  const start = await position();
  await drag(page, await head(page, id), 180, 130);
  // The drag persists on its own async PATCH; wait until the stored row moves.
  await expect.poll(position).not.toEqual(start);
  const moved = await position();

  await expect(card).toHaveAttribute("data-status", "answered", { timeout: 15000 });
  await settle(page);
  // Completion must carry the dragged placement, not the run-start position.
  expect(await position()).toEqual(moved);
});

test.describe("mobile", () => {
  test.use(iphone13);

  test("answered card and its drawer fit the phone", async ({ page }) => {
    await open(page);
    const card = await ask(page, "What is CUBIC?");
    await expect(card).toHaveAttribute("data-status", "answered", { timeout: 10000 });

    // Re-center once the answer is settled: the camera first moves while the card
    // is still streaming, so that framing shifts between runs. A palette jump
    // uses the final measured size and makes the screenshot deterministic.
    await jump(page, "What is CUBIC");
    const input = await openDrawer(card);

    await settle(page);

    const viewport = page.viewportSize()!;
    const box = await card.boundingBox();
    const drawer = await card.locator('[data-testid^="drawer-"]').first().boundingBox();
    const body = await card.locator('[data-slot="card-content"]').boundingBox();
    if (!box || !drawer || !body) throw new Error("missing box");

    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(drawer.y).toBeGreaterThanOrEqual(box.y + box.height);
    expect(drawer.y + drawer.height).toBeLessThanOrEqual(viewport.height);
    expect(body.height).toBeGreaterThan(60);
    await expect(input).toBeFocused();

    await expect(page).toHaveScreenshot("answered-card-mobile.png");
  });
});
