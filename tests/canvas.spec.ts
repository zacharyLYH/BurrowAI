import { devices, expect, test, type Page } from "@playwright/test";
import { fixtureNodes , fixtureBurrow} from "./fixtures.ts";
import { resetDemoBurrow } from "./db.ts";
import { open, head, rootId, viewportMatrix } from "./helpers.ts";

const viewportTransform = (page: Page) =>
  page
    .locator(".react-flow__viewport")
    .evaluate((element) => getComputedStyle(element).transform);

// Two columns, uneven heights, the longest card in the middle: nothing shares a row.
const scattered: Record<string, { x: number; y: number }> = {
  node_root: { x: 40, y: 440 },
  node_why: { x: 420, y: 60 },
  node_cubic: { x: 40, y: 660 },
  node_long: { x: 420, y: 260 },
};

// Writes the scatter (and optionally the server-owned camera), then reloads.
const scatter = async (page: Page, camera?: { x: number; y: number; zoom: number }) => {
  for (const [id, position] of Object.entries(scattered)) {
    await page.request.patch(`/api/nodes/${id}`, { data: { position } });
  }
  if (camera) await page.request.patch(`/api/burrows/${fixtureBurrow.id}`, { data: { viewport: camera } });
  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  await expect(page.locator(".react-flow__edge")).toHaveCount(3);
};

// Cameras that frame the whole scatter (its painted size, not the seed size), so
// no card is cut at the fold and every edge is in shot.
const DESKTOP_CAMERA = { x: 308, y: 0, zoom: 0.85 };
const PHONE_CAMERA = { x: -8, y: 100, zoom: 0.52 };

test.beforeEach(async ({ page }) => {
  resetDemoBurrow();
  await open(page);
});

test("pans and zooms the plane", async ({ page }) => {
  const before = await viewportTransform(page);

  const box = await page.locator(".react-flow__pane").boundingBox();
  if (!box) throw new Error("no pane");
  // Bottom-right corner: the card row sits above it at every zoom.
  const startX = box.x + box.width - 40;
  const startY = box.y + box.height - 40;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX - 140, startY, { steps: 10 });
  await page.mouse.up();

  await expect.poll(() => viewportTransform(page)).not.toBe(before);

  const panScale = (await viewportMatrix(page)).scale;
  await page.getByRole("button", { name: "Zoom in" }).click();
  // The toolbar animates the zoom, so poll instead of reading once.
  await expect
    .poll(async () => (await viewportMatrix(page)).scale)
    .toBeGreaterThan(panScale);
});

test("cards line up wide without overlap", async ({ page }) => {
  const boxes = await Promise.all(
    fixtureNodes.map((node) =>
      page.locator(`.react-flow__node[data-id="${node.id}"]`).boundingBox(),
    ),
  );
  if (boxes.some((box) => !box)) throw new Error("missing node box");
  const row = boxes as { x: number; y: number; width: number }[];

  // Relaxed default: one wide row, left to right, nothing stacked.
  for (const box of row) expect(Math.abs(box.y - row[0].y)).toBeLessThan(1);
  const sorted = [...row].sort((a, b) => a.x - b.x);
  for (let i = 1; i < sorted.length; i++) {
    expect(sorted[i - 1].x + sorted[i - 1].width).toBeLessThanOrEqual(sorted[i].x);
  }
});

test("long node body scrolls inside its card", async ({ page }) => {
  const body = page.getByTestId("card-node_long").locator('[data-slot="card-content"]');

  const metrics = await body.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);

  await body.evaluate((element) => {
    element.scrollTop = 200;
  });
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
});

test("scrolling pans the plane, and the wheel still scrolls a card body", async ({ page }) => {
  const before = await viewportMatrix(page);

  // Over the plane: two-finger scroll pans; the zoom stays put.
  await page.mouse.move(400, 690);
  await page.mouse.wheel(0, 240);
  await expect.poll(async () => (await viewportMatrix(page)).y).not.toBe(before.y);
  expect((await viewportMatrix(page)).scale).toBe(before.scale);

  // Over a card body: the wheel scrolls the text instead of the plane.
  const panned = await viewportMatrix(page);
  const body = page.getByTestId("card-node_long").locator('[data-slot="card-content"]');
  const box = await body.boundingBox();
  if (!box) throw new Error("no body");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 200);
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect((await viewportMatrix(page)).y).toBe(panned.y);
});

test("edges leave the source card's bottom edge", async ({ page }) => {
  await expect(page.locator(".react-flow__edge")).toHaveCount(3);

  const geometry = await page.evaluate(() => {
    const node = document.querySelector('.react-flow__node[data-id="node_root"]') as HTMLElement;
    const path = document.querySelector(".react-flow__edge-path") as SVGPathElement | null;
    const matrix = path?.getScreenCTM();
    if (!node || !path || !matrix) throw new Error("missing edge");
    const start = path.getPointAtLength(0);
    const point = new DOMPoint(start.x, start.y).matrixTransform(matrix);
    const rect = node.getBoundingClientRect();
    return { x: point.x, y: point.y, rect: { left: rect.left, right: rect.right, bottom: rect.bottom } };
  });

  // The parent's source handle is on its bottom border, mid-width; a stale
  // measurement leaves the edge drawing inside the card, where the body hides it.
  expect(geometry.x).toBeGreaterThan(geometry.rect.left);
  expect(geometry.x).toBeLessThan(geometry.rect.right);
  expect(Math.abs(geometry.y - geometry.rect.bottom)).toBeLessThan(8);
});

test("edges follow cards that are not in a row", async ({ page }) => {
  // Two columns, no shared row, and the longest card in the middle: the edge
  // anchors must route each edge from the parent's bottom into the child's top.
  await scatter(page, DESKTOP_CAMERA);

  const pairs = fixtureNodes.flatMap((node) =>
    node.parentId ? [{ parentId: node.parentId, childId: node.id }] : [],
  );
  const routed = await page.evaluate((pairs) => {
    const box = (id: string) => {
      const node = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
      const rect = node.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    };

    return pairs.map(({ parentId, childId }) => {
      const path = document.querySelector<SVGPathElement>(
        `.react-flow__edge[data-id="${parentId}-${childId}"] .react-flow__edge-path`,
      )!;
      const matrix = path.getScreenCTM()!;
      const at = (length: number) => {
        const point = path.getPointAtLength(length);
        return new DOMPoint(point.x, point.y).matrixTransform(matrix);
      };
      return {
        start: at(0),
        end: at(path.getTotalLength()),
        parent: box(parentId),
        child: box(childId),
      };
    });
  }, pairs);

  expect(routed).toHaveLength(3);
  for (const { start, end, parent, child } of routed) {
    expect(start.x).toBeGreaterThan(parent.left);
    expect(start.x).toBeLessThan(parent.right);
    expect(Math.abs(start.y - parent.bottom)).toBeLessThan(2);
    expect(end.x).toBeGreaterThan(child.left);
    expect(end.x).toBeLessThan(child.right);
    expect(Math.abs(end.y - child.top)).toBeLessThan(2);
  }

  await expect(page).toHaveScreenshot("scattered-edges.png", {
    animations: "disabled",
  });
});

test("a resized card moves its content, not just its frame", async ({ page }) => {
  const body = page.getByTestId(`card-${rootId}`).locator('[data-slot="card-content"]');
  const beforeBody = await body.evaluate((element) => element.clientHeight);

  const grip = page.locator(".react-flow__resize-control.bottom.right").first();
  const from = await grip.boundingBox();
  if (!from) throw new Error("no grip");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 150, from.y + 90, { steps: 12 });
  await page.mouse.up();

  // The body grows with the card, so the text reflows inside the new box.
  expect(await body.evaluate((element) => element.clientHeight)).toBeGreaterThan(beforeBody + 40);
  await expect(page).toHaveScreenshot("resized-card.png", { animations: "disabled" });
});

test("a resized card can be sent behind and clicked back to the front", async ({ page }) => {
  const grip = page.locator(".react-flow__resize-control.bottom.right").first();
  const from = await grip.boundingBox();
  if (!from) throw new Error("no grip");

  // Grow the root card so it runs under its neighbour.
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 200, from.y + 60, { steps: 12 });
  await page.mouse.up();

  const overlap = await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('[data-card-id="node_root"]')!.getBoundingClientRect();
    const why = document.querySelector<HTMLElement>('[data-card-id="node_why"]')!.getBoundingClientRect();
    if (root.right < why.left + 20) throw new Error("cards do not overlap");
    return { x: why.left + 10, y: why.top + 40 };
  });
  const topmost = () =>
    page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return element?.closest<HTMLElement>("[data-card-id]")?.dataset.cardId ?? "";
    }, overlap);

  // Resizing raises the card, so it sits over the neighbour it grew into.
  expect(await topmost()).toBe("node_root");

  // The neighbour's visible sliver brings it back to the front.
  const whyBox = await page.locator('[data-card-id="node_why"]').boundingBox();
  if (!whyBox) throw new Error("no neighbour");
  await page.mouse.click(whyBox.x + whyBox.width - 20, whyBox.y + 40);
  expect(await topmost()).toBe("node_why");

  const rootHead = await head(page, rootId);
  await page.mouse.click(rootHead.x, rootHead.y);
  expect(await topmost()).toBe("node_root");
});

test("stable visuals", async ({ page }) => {
  // Whole viewport, relaxed default positions, no dragging first.
  await expect(page).toHaveScreenshot("canvas.png", { animations: "disabled" });
});

const { defaultBrowserType: _browser, ...iphone13 } = devices["iPhone 13"];

test.describe("mobile", () => {
  test.use(iphone13);

  test("stable visuals", async ({ page }) => {
    await expect(page).toHaveScreenshot("canvas-mobile.png", { animations: "disabled" });
  });

  // The scatter is wider than the phone, so the camera is pulled back until the
  // whole shape — and every edge — is in frame.
  test("scattered edges stay attached when zoomed out", async ({ page }) => {
    await scatter(page, PHONE_CAMERA);
    await expect(page).toHaveScreenshot("scattered-edges-mobile.png", {
      animations: "disabled",
    });
  });
});
