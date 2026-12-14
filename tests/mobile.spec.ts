import { devices, expect, test, type Page } from "@playwright/test";
import { resetDemoBurrow, readNodeRow, readViewport } from "./db.ts";
import {
  burrowNodes,
  card,
  cards,
  jump,
  open,
  openPassageAsk,
  rootId,
  selectPassage,
  signInContext,
  viewportMatrix,
} from "./helpers.ts";

const { defaultBrowserType: _browser, ...iphone13 } = devices["iPhone 13"];
test.use(iphone13);
test.beforeEach(() => resetDemoBurrow());

const tap = async (page: Page, testId: string) => {
  const target = page.getByTestId(testId);
  await expect(target).toBeVisible();
  await target.tap();
};

test("mobile chrome is reachable and legible", async ({ page }) => {
  await open(page);

  // Palette jumps to a card, which also centers it for the rest of the test.
  await jump(page, "CUBIC win");
  await expect(card(page, "node_cubic")).toBeInViewport();

  await tap(page, "open-settings");
  const sheet = page.getByTestId("settings");
  await expect(sheet).toBeVisible();
  const box = await sheet.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(300);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  await tap(page, "menu-node_cubic");
  await expect(page.getByTestId("menu-panel-node_cubic")).toBeVisible();
  await page.keyboard.press("Escape");

  const size = await page
    .getByTestId("body-node_cubic")
    .evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  expect(size).toBeGreaterThanOrEqual(13);
});

test("tapping the follow-up button opens the drawer", async ({ page }) => {
  await open(page);
  await tap(page, `drawer-handle-${rootId}`);

  const input = page.getByTestId(`drawer-input-${rootId}`);
  await expect(input).toBeFocused();
  await input.fill("Why does the window grow?");
  // A phone keyboard types: Return is a newline, never send.
  await input.press("Enter");
  await expect(input).toHaveValue("Why does the window grow?\n");
  await expect(cards(page)).toHaveCount(4);

  // Send is the only way out on touch.
  await tap(page, `drawer-send-${rootId}`);
  await expect(cards(page)).toHaveCount(5);
});

test("tapping a preset in the drawer asks without closing it", async ({ page }) => {
  await open(page);
  await tap(page, `drawer-handle-${rootId}`);
  await expect(page.getByTestId(`drawer-input-${rootId}`)).toBeFocused();

  // Tapping the preset blurs the textarea; the drawer must stay open long
  // enough for the tap to land.
  await page.getByTestId(`drawer-preset-${rootId}-0`).tap();
  await expect(cards(page)).toHaveCount(5);
  await expect(page.getByTestId(`drawer-input-${rootId}`)).toHaveCount(1);
});

test("the app viewport cannot pan the toolbar off the safe area", async ({ page }) => {
  await open(page);
  const before = await page.getByTestId("toolbar").boundingBox();
  if (!before) throw new Error("no toolbar");

  // iOS reveals a focused input by panning the document. Anything that makes
  // the document scrollable drags absolute chrome (the toolbar) with it, out
  // of the safe area and away from the user's taps.
  const after = await page.evaluate(() => {
    const spacer = document.createElement("div");
    spacer.style.height = "2000px";
    document.body.append(spacer);
    window.scrollTo(0, 400);
    return {
      scrollY: window.scrollY,
      bodyPosition: getComputedStyle(document.body).position,
      rootOverflow: getComputedStyle(document.documentElement).overflow,
      shellPosition: getComputedStyle(document.querySelector('[data-testid="app"]')!).position,
      toolbarPosition: getComputedStyle(document.querySelector('[data-testid="toolbar"]')!)
        .position,
      toolbarTop: document
        .querySelector('[data-testid="toolbar"]')!
        .getBoundingClientRect().top,
    };
  });

  expect(after.scrollY).toBe(0);
  expect(after.bodyPosition).toBe("fixed");
  expect(after.rootOverflow).toBe("hidden");
  expect(after.shellPosition).toBe("fixed");
  expect(after.toolbarPosition).toBe("absolute");
  expect(after.toolbarTop).toBeCloseTo(before.y, 0);
});

test("the app follows a visual viewport pan", async ({ page }) => {
  // iOS can pan the visible region without scrolling the document. Inject the
  // panned geometry before the app mounts, then prove the shell, toolbar and
  // taps all live inside the region the user can actually see.
  await page.addInitScript(() => {
    const real = window.visualViewport;
    if (!real) return;
    const fake = {
      width: 390,
      height: 400,
      offsetTop: 300,
      offsetLeft: 0,
      scale: 1,
      addEventListener: real.addEventListener.bind(real),
      removeEventListener: real.removeEventListener.bind(real),
      dispatchEvent: real.dispatchEvent.bind(real),
    } as unknown as VisualViewport;
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      get: () => fake,
    });
  });
  await open(page);

  const shell = await page.getByTestId("app").boundingBox();
  const toolbar = await page.getByTestId("toolbar").boundingBox();
  if (!shell || !toolbar) throw new Error("no shell or toolbar");
  expect(shell.y).toBeCloseTo(300, 0);
  expect(shell.height).toBeCloseTo(400, 0);
  expect(toolbar.y).toBeGreaterThanOrEqual(300 + 8 - 1);

  // A control inside the shell is still directly tappable.
  await tap(page, `drawer-handle-${rootId}`);
  await expect(page.getByTestId(`drawer-input-${rootId}`)).toBeFocused();
});

test("the canvas fills the app shell when the visible viewport grows", async ({ page }) => {
  // Safari's URL bar collapsing makes the visible viewport taller than `svh`.
  // The shell already tracks the visible height; the canvas must fill the shell,
  // not stop at the small viewport and leave a strip of bare background.
  await page.addInitScript(() => {
    const real = window.visualViewport;
    if (!real) return;
    const fake = {
      width: 390,
      height: 800,
      offsetTop: 0,
      offsetLeft: 0,
      scale: 1,
      addEventListener: real.addEventListener.bind(real),
      removeEventListener: real.removeEventListener.bind(real),
      dispatchEvent: real.dispatchEvent.bind(real),
    } as unknown as VisualViewport;
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      get: () => fake,
    });
  });
  await open(page);

  const shell = await page.getByTestId("app").boundingBox();
  const canvas = await page.getByTestId("canvas").boundingBox();
  if (!shell || !canvas) throw new Error("no shell or canvas");
  expect(shell.height).toBeCloseTo(800, 0);
  expect(canvas.height).toBeCloseTo(shell.height, 0);
  expect(canvas.y + canvas.height).toBeCloseTo(shell.y + shell.height, 0);
});

test("the canvas grows when the visible viewport grows after mount", async ({ page }) => {
  await page.addInitScript(() => {
    const real = window.visualViewport;
    if (!real) return;
    const fake = {
      width: 390,
      height: 700,
      offsetTop: 0,
      offsetLeft: 0,
      scale: 1,
      addEventListener: real.addEventListener.bind(real),
      removeEventListener: real.removeEventListener.bind(real),
      dispatchEvent: real.dispatchEvent.bind(real),
    } as unknown as VisualViewport;
    (window as unknown as { __fakeViewport: VisualViewport }).__fakeViewport = fake;
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      get: () => fake,
    });
  });
  await open(page);

  const shell = page.getByTestId("app");
  const canvas = page.getByTestId("canvas");
  expect((await shell.boundingBox())?.height).toBeCloseTo(700, 0);
  expect((await canvas.boundingBox())?.height).toBeCloseTo(700, 0);

  // Safari's URL bar collapsing grows the visible viewport after mount.
  await page.evaluate(() => {
    const fake = (window as unknown as { __fakeViewport: VisualViewport }).__fakeViewport;
    (fake as unknown as { height: number }).height = 844;
    window.visualViewport!.dispatchEvent(new Event("resize"));
  });

  await expect.poll(async () => (await shell.boundingBox())?.height).toBeCloseTo(844, 0);
  await expect.poll(async () => (await canvas.boundingBox())?.height).toBeCloseTo(844, 0);
  const flow = page.locator(".react-flow");
  expect((await flow.boundingBox())?.height).toBeCloseTo(844, 0);
  const bottomIsCanvas = await page.evaluate(() => {
    const element = document.elementFromPoint(window.innerWidth / 2, window.innerHeight - 2);
    return Boolean(element?.closest(".react-flow"));
  });
  expect(bottomIsCanvas).toBe(true);
});

test("the shell covers the layout viewport when the visual viewport is shorter", async ({
  page,
}) => {
  await page.addInitScript(() => {
    // iOS can leave both readings short after the keyboard closes. The document
    // layout viewport is the one that still knows where the screen ends.
    Object.defineProperty(window, "innerHeight", { configurable: true, get: () => 600 });
    const real = window.visualViewport;
    if (!real) return;
    const fake = {
      width: 390,
      height: 600,
      offsetTop: 0,
      offsetLeft: 0,
      scale: 1,
      addEventListener: real.addEventListener.bind(real),
      removeEventListener: real.removeEventListener.bind(real),
      dispatchEvent: real.dispatchEvent.bind(real),
    } as unknown as VisualViewport;
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      get: () => fake,
    });
  });
  await open(page);

  const layoutHeight = await page.evaluate(() => document.documentElement.clientHeight);
  const shell = await page.getByTestId("app").boundingBox();
  const canvas = await page.getByTestId("canvas").boundingBox();
  if (!shell || !canvas) throw new Error("no shell or canvas");
  expect(shell.height).toBeCloseTo(layoutHeight, 0);
  expect(canvas.y + canvas.height).toBeCloseTo(layoutHeight, 0);

  const bottomIsCanvas = await page.evaluate(() => {
    const element = document.elementFromPoint(
      window.innerWidth / 2,
      document.documentElement.clientHeight - 2,
    );
    return Boolean(element?.closest(".react-flow"));
  });
  expect(bottomIsCanvas).toBe(true);
});

test("clearing a suggested follow-up leaves the toolbar anchored and the drawer tappable", async ({
  page,
}) => {
  await open(page);
  const root = card(page, rootId);
  const toolbar = page.getByTestId("toolbar");
  const toolbarBefore = await toolbar.boundingBox();
  const handle = root.getByTestId(`drawer-handle-${rootId}`);
  await expect(handle).toBeVisible();

  // The chip opens the drawer with a draft and focuses its field.
  await root.locator(`[data-testid^="chip-${rootId}-"]`).first().tap();
  const input = page.getByTestId(`drawer-input-${rootId}`);
  await expect(input).toBeFocused();

  // iOS auto-zooms focused controls below 16px; that zoom pans the visual
  // viewport, which is how the toolbar escaped into the island before.
  const fontSize = await input.evaluate((element) =>
    parseFloat(getComputedStyle(element).fontSize),
  );
  expect(fontSize).toBeGreaterThanOrEqual(16);

  // Reproduce the clearing gesture: select all, delete, then dismiss.
  await input.evaluate((element) => (element as HTMLTextAreaElement).select());
  await page.keyboard.press("Backspace");
  await expect(input).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(handle).toBeVisible();

  expect(await toolbar.boundingBox()).toEqual(toolbarBefore);
  await handle.tap();
  await expect(input).toBeFocused();
});

test("a real long-press selection opens the ask step, not the popover", async ({ page }) => {
  await open(page);

  // Real touch input: a held finger makes Chromium select the word under it.
  // No range injection and no mocked selection hook.
  const paragraph = card(page, "node_root").locator(".db-markdown p").first();
  const target = await paragraph.boundingBox();
  if (!target) throw new Error("no paragraph");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.synthesizeTapGesture", {
    x: target.x + target.width / 2,
    y: target.y + target.height / 2,
    duration: 900,
    tapCount: 1,
    gestureSourceType: "touch",
  });

  // Blink commits the native word selection asynchronously after the gesture,
  // so read it once it exists instead of racing the gesture dispatch.
  const readPassage = () =>
    page.evaluate(() => window.getSelection()?.toString().trim() ?? "");
  await expect.poll(readPassage).not.toBe("");
  const passage = await readPassage();

  const pill = page.getByTestId("selection-ask");
  await expect(pill).toBeVisible();
  await expect(page.getByTestId("ask-popover")).toHaveCount(0);
  // Showing the ask step must not consume the native selection.
  expect(await page.evaluate(() => window.getSelection()?.toString().trim() ?? "")).toBe(passage);

  // The pill is a real tap target, placed clear of the safe area.
  const pillBox = await pill.boundingBox();
  const viewport = page.viewportSize();
  if (!pillBox || !viewport) throw new Error("no pill");
  expect(pillBox.x).toBeGreaterThanOrEqual(0);
  expect(pillBox.x + pillBox.width).toBeLessThanOrEqual(viewport.width + 1);

  await pill.tap();
  const popover = page.getByTestId("ask-popover");
  await expect(popover).toBeVisible();
  const box = await popover.boundingBox();
  if (!box) throw new Error("no popover");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);

  await page.getByTestId("ask-preset-0").tap();
  await expect(cards(page)).toHaveCount(5);
  const child = cards(page).last();
  const childId = (await child.getAttribute("data-testid"))!.replace("card-", "");
  await expect(child.getByTestId(`reference-${childId}`)).toContainText(passage);
  await expect(card(page, rootId).locator("mark")).toHaveCount(0);

  expect(
    (await burrowNodes(page)).some(
      (node) => node.parentId === "node_root" && node.origin.selectedText === passage,
    ),
  ).toBe(true);

  // The canvas still pans with a finger after selection and asking.
  const panePoint = await page.evaluate(() => {
    for (let y = 100; y < window.innerHeight - 100; y += 20) {
      for (let x = 20; x < window.innerWidth - 20; x += 20) {
        if (document.elementFromPoint(x, y)?.classList.contains("react-flow__pane")) {
          return { x, y };
        }
      }
    }
    return null;
  });
  if (!panePoint) throw new Error("no empty pane");
  const beforePan = await viewportMatrix(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [panePoint] });
  for (let step = 1; step <= 8; step++) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: panePoint.x + step * 10, y: panePoint.y + step * 5 }],
    });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect
    .poll(async () => {
      const afterPan = await viewportMatrix(page);
      return Math.abs(afterPan.x - beforePan.x) + Math.abs(afterPan.y - beforePan.y);
    })
    .toBeGreaterThan(8);
});

test("the ask popover survives the keyboard pan that follows focus", async ({ page }) => {
  await open(page);
  await selectPassage(page, rootId);
  await openPassageAsk(page, { touch: true });

  // The input takes focus, so iOS opens the keyboard and pans the layout
  // viewport to clear it. That pan fires a scroll event; it is not a canvas pan
  // and must not dismiss the dialog the tap just opened.
  await expect(page.getByTestId("ask-input")).toBeFocused();
  await page.evaluate(() => window.dispatchEvent(new Event("scroll")));
  await expect(page.getByTestId("ask-popover")).toBeVisible();
});

test("the burrows sheet list scrolls on mobile", async ({ page }) => {
  await open(page);
  for (let index = 0; index < 20; index += 1) {
    const created = await page.request.post("/api/burrows", {
      data: { title: `Scroll burrow ${index}` },
    });
    expect(created.ok()).toBe(true);
  }
  // The sidebar loads once per page load; refresh so the new rows exist.
  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  await page.getByTestId("open-burrows").tap();
  const sheet = page.getByRole("dialog", { name: "Burrows" });
  await expect(sheet).toBeVisible();
  const list = page.getByTestId("burrow-list");
  await expect(list).toBeVisible();

  const metrics = await list.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    overflowY: getComputedStyle(element).overflowY,
  }));
  expect(metrics.overflowY).toBe("auto");
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);

  await list.hover();
  await page.mouse.wheel(0, 400);
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
});

test("the settings sheet body scrolls on mobile", async ({ page }) => {
  await open(page);
  await page.getByTestId("open-settings").tap();
  const body = page.locator(".db-sheet-body");
  await expect(body).toBeVisible();
  // Open every section so the sheet has more content than one screen.
  for (const trigger of await page.locator('[data-testid^="settings-section-"]').all()) {
    await trigger.click();
  }

  const metrics = await body.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    overflowY: getComputedStyle(element).overflowY,
  }));
  expect(metrics.overflowY).toBe("auto");
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);

  await body.hover();
  await page.mouse.wheel(0, 400);
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
});

test("the settings sheet clears the bottom safe area", async ({ page }) => {
  await open(page);
  await page.addStyleTag({ content: ":root{--db-safe-bottom:34px}" });
  await page.getByTestId("open-settings").tap();
  await expect(page.getByTestId("settings")).toBeVisible();

  const footer = await page.locator(".db-sheet-foot").boundingBox();
  if (!footer) throw new Error("no sheet footer");
  expect(footer.y + footer.height).toBeLessThanOrEqual(page.viewportSize()!.height - 34);
});

test("the ask step clears the top safe area", async ({ page }) => {
  await open(page);
  // Put the card at the top, where an island/status bar actually is.
  await page.request.patch("/api/burrows/burrow_fixture", {
    data: { viewport: { x: 60, y: 10, zoom: 0.8 } },
  });
  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  await page.addStyleTag({ content: ":root{--db-safe-top:59px}" });

  await selectPassage(page, rootId);
  const pill = page.getByTestId("selection-ask");
  await expect(pill).toBeVisible();
  const box = await pill.boundingBox();
  if (!box) throw new Error("no pill");
  expect(box.y).toBeGreaterThanOrEqual(59);
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
});

test("the passage dialog stays visible when the viewport shrinks", async ({ page }) => {
  await open(page);
  // A passage low on the screen, where a keyboard covers it.
  await page.request.patch(`/api/nodes/${rootId}`, { data: { position: { x: 0, y: 350 } } });
  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);

  await selectPassage(page, rootId);
  await openPassageAsk(page, { touch: true });
  const popover = page.getByTestId("ask-popover");

  await page.setViewportSize({ width: 390, height: 500 });
  await expect
    .poll(async () => {
      const box = await popover.boundingBox();
      return box ? box.y + box.height : Number.POSITIVE_INFINITY;
    })
    .toBeLessThanOrEqual(500);
  const box = await popover.boundingBox();
  if (!box) throw new Error("no popover");
  expect(box.y).toBeGreaterThanOrEqual(0);
});

test("a follow-up input stays above a shrinking viewport", async ({ page }) => {
  await open(page);
  // Put the root card low, then reload so the camera keeps the stored position.
  await page.request.patch(`/api/nodes/${rootId}`, { data: { position: { x: 0, y: 350 } } });
  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);

  await tap(page, `drawer-handle-${rootId}`);
  const input = page.getByTestId(`drawer-input-${rootId}`);
  await expect(input).toBeFocused();
  const before = await input.boundingBox();
  if (!before) throw new Error("no input");
  // The simulated keyboard would cover it before the camera moves.
  expect(before.y + before.height).toBeGreaterThan(500);

  await page.setViewportSize({ width: 390, height: 500 });
  await expect
    .poll(async () => {
      const box = await input.boundingBox();
      return box ? box.y + box.height : Number.POSITIVE_INFINITY;
    })
    .toBeLessThanOrEqual(500 - 12 + 1);
});

test("a finger can resize a card from its corner", async ({ page }) => {
  await open(page);
  const root = card(page, rootId);
  const before = await root.boundingBox();
  const grip = await page.locator(".react-flow__resize-control.bottom.right").first().boundingBox();
  if (!before || !grip) throw new Error("no card");

  // Real touch input: one finger on the corner, dragged out and down.
  const cdp = await page.context().newCDPSession(page);
  const start = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
  for (let step = 1; step <= 10; step++) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: start.x + step * 8, y: start.y + step * 6 }],
    });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

  const after = await root.boundingBox();
  if (!after) throw new Error("no card");
  expect(after.width).toBeGreaterThan(before.width + 30);
  expect(after.height).toBeGreaterThan(before.height + 20);
});

test("mobile restores the shared camera", async ({ page }) => {
  await open(page);
  await expect.poll(async () => (await viewportMatrix(page)).x).toBeCloseTo(readViewport().x, 0);
  const matrix = await viewportMatrix(page);
  expect(matrix.y).toBeCloseTo(readViewport().y, 0);
  expect(matrix.scale).toBeCloseTo(readViewport().zoom, 2);
  await expect(card(page, rootId)).toBeVisible();
});

test("a desktop drag lands on mobile unchanged", async ({ page }) => {
  await open(page);
  const head = await card(page, rootId).locator(".db-card-head").boundingBox();
  if (!head) throw new Error("no head");
  await page.mouse.move(head.x + head.width / 2, head.y + head.height / 2);
  await page.mouse.down();
  await page.mouse.move(head.x + head.width / 2 + 90, head.y + head.height / 2 + 40, { steps: 10 });
  await page.mouse.up();

  await expect.poll(() => readNodeRow(rootId)?.position_x ?? 0).toBeGreaterThan(50);
  await page.waitForTimeout(500);
  const saved = readNodeRow(rootId)!;
  const savedViewport = readViewport();

  // The phone is a separate context reading the same rows.
  const phone = await page.context().browser()!.newContext({ ...iphone13, baseURL: "http://localhost:5173" });
  const mobile = await phone.newPage();
  await signInContext(phone);
  await mobile.goto("/app");
  await expect(mobile.locator(".react-flow__node")).toHaveCount(4);

  const matrix = await viewportMatrix(mobile);
  expect(matrix.x).toBeCloseTo(savedViewport.x, 0);
  expect(matrix.y).toBeCloseTo(savedViewport.y, 0);
  expect(matrix.scale).toBeCloseTo(savedViewport.zoom, 2);

  const phoneBox = await card(mobile, rootId).boundingBox();
  const desktopBox = await card(page, rootId).boundingBox();
  if (!phoneBox || !desktopBox) throw new Error("no card");
  // React Flow re-measures nodes on mount; a few sub-pixel points of drift is fine.
  expect(Math.abs(phoneBox.x - desktopBox.x)).toBeLessThan(6);
  expect(Math.abs(phoneBox.y - desktopBox.y)).toBeLessThan(6);
  expect(saved.position_x).toBeCloseTo(readNodeRow(rootId)!.position_x, 2);
  await phone.close();
});
