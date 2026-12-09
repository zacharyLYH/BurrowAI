import { expect, test } from "@playwright/test";
import { fixtureBurrow } from "./fixtures.ts";
import { readNodeRow, readViewport, resetDemoBurrow } from "./db.ts";
import {
  baseCount,
  burrowNodes,
  card,
  closeBurrows,
  drag,
  head,
  open,
  rootId,
  viewportMatrix,
} from "./helpers.ts";

test.beforeEach(() => resetDemoBurrow());

test("dragging a head moves only that card and writes its position", async ({ page }) => {
  await open(page);
  const before = await card(page, rootId).boundingBox();
  const otherBefore = await card(page, "node_why").boundingBox();
  if (!before || !otherBefore) throw new Error("no card");

  await drag(page, await head(page, rootId), 70, 50);

  const after = await card(page, rootId).boundingBox();
  const otherAfter = await card(page, "node_why").boundingBox();
  if (!after || !otherAfter) throw new Error("no card");
  expect(after.x - before.x).toBeGreaterThan(40);
  expect(after.y - before.y).toBeGreaterThan(20);
  expect(otherAfter.x).toBeCloseTo(otherBefore.x, 0);

  // Flow coordinates go to the DB unchanged.
  await expect.poll(() => readNodeRow(rootId)?.position_x).toBeGreaterThan(30);
});

test("position and camera survive a reload", async ({ page }) => {
  await open(page);
  await drag(page, await head(page, rootId), 90, 70);
  await expect.poll(() => readNodeRow(rootId)?.position_x).toBeGreaterThan(40);

  const pane = await page.locator(".react-flow__pane").boundingBox();
  if (!pane) throw new Error("no pane");
  await drag(page, { x: pane.x + 60, y: pane.y + pane.height - 80 }, -150, 40);

  await expect.poll(() => readViewport().x).not.toBe(fixtureBurrow.viewport.x);
  await page.waitForTimeout(500);
  const saved = readViewport();
  const savedPosition = readNodeRow(rootId)!;

  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);

  // No fit-on-load: the stored camera comes back verbatim.
  await expect.poll(async () => (await viewportMatrix(page)).x).toBeCloseTo(saved.x, 0);
  const matrix = await viewportMatrix(page);
  expect(matrix.y).toBeCloseTo(saved.y, 0);
  expect(matrix.scale).toBeCloseTo(saved.zoom, 2);

  // And the card sits where the server put it.
  const root = (await burrowNodes(page)).find((node) => node.id === rootId);
  expect(root?.position.x).toBeCloseTo(savedPosition.position_x, 1);
  expect(root?.position.y).toBeCloseTo(savedPosition.position_y, 1);
});

test("panning then switching burrows still saves the camera", async ({ page }) => {
  await open(page);
  const pane = await page.locator(".react-flow__pane").boundingBox();
  if (!pane) throw new Error("no pane");
  await drag(page, { x: pane.x + 60, y: pane.y + pane.height - 80 }, -150, 40);
  const panned = await viewportMatrix(page);

  // Switch before the 300ms viewport debounce would fire.
  await page.getByTestId("burrow-row-burrow_second").click();
  await expect(page.getByTestId("empty-canvas")).toBeVisible();
  await expect
    .poll(() => Math.abs(readViewport().x - panned.x), { timeout: 5000 })
    .toBeLessThan(1);
});

test("shift-drag carries the branch", async ({ page }) => {
  await open(page);
  const childBefore = await card(page, "node_why").boundingBox();
  if (!childBefore) throw new Error("no card");

  await drag(page, await head(page, rootId), 80, 0, ["Shift"]);

  const childAfter = await card(page, "node_why").boundingBox();
  if (!childAfter) throw new Error("no card");
  expect(childAfter.x - childBefore.x).toBeGreaterThan(50);
});

test("cards size to content until you resize one, and the size persists", async ({ page }) => {
  await open(page);

  const short = await card(page, rootId).boundingBox();
  const long = await card(page, "node_long").boundingBox();
  if (!short || !long) throw new Error("no card");
  expect(long.height).toBeGreaterThan(short.height + 40);

  // Drag the bottom-right handle to resize the card.
  const root = card(page, rootId);
  const handle = page.locator(".react-flow__resize-control.bottom.right").first();
  const from = await handle.boundingBox();
  if (!from) throw new Error("no resize handle");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 120, from.y + 60, { steps: 10 });

  // The box must follow the pointer before release, not jump on mouseup.
  await expect
    .poll(async () => (await root.boundingBox())?.width ?? 0)
    .toBeGreaterThan(short.width + 60);
  await page.mouse.up();

  const resized = await root.boundingBox();
  if (!resized) throw new Error("no card");
  expect(resized.width).toBeGreaterThan(short.width + 60);
  expect(resized.height).toBeGreaterThan(short.height + 30);

  // The size is server-owned, so a reload keeps it.
  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(baseCount);
  const reloaded = await card(page, rootId).boundingBox();
  if (!reloaded) throw new Error("no card");
  expect(Math.abs(reloaded.width - resized.width)).toBeLessThan(2);
  expect(Math.abs(reloaded.height - resized.height)).toBeLessThan(2);

  await root.hover();
  const again = await page.locator(".react-flow__resize-control.bottom.right").first().boundingBox();
  if (!again) throw new Error("no resize handle");
  await page.mouse.move(again.x + again.width - 5, again.y + again.height - 5);
  await page.mouse.down();
  await page.mouse.move(again.x + again.width + 10, again.y + again.height + 6, { steps: 4 });
  const during = await root.boundingBox();
  await page.mouse.up();
  if (!during) throw new Error("no card");
  expect(during.width).toBeGreaterThanOrEqual(reloaded.width - 1);
  expect(during.height).toBeGreaterThanOrEqual(reloaded.height - 1);
});

test("a content-sized card resizes from its measured box", async ({ page }) => {
  await open(page);
  await page.request.patch("/api/nodes/node_long", { data: { position: { x: 500, y: 0 } } });
  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(baseCount);

  const long = card(page, "node_long");
  const before = await long.boundingBox();
  if (!before) throw new Error("no card");
  const handle = long
    .locator("xpath=..")
    .locator(".react-flow__resize-control.bottom.right");
  const from = await handle.boundingBox();
  if (!from) throw new Error("no resize handle");
  await page.mouse.move(from.x + from.width - 5, from.y + from.height - 5);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width + 10, from.y + from.height + 6, { steps: 4 });
  const during = await long.boundingBox();
  await page.mouse.up();
  if (!during) throw new Error("no card");

  expect(during.height).toBeGreaterThanOrEqual(before.height - 1);
  expect(during.width).toBeGreaterThan(before.width + 5);
});

test("resizing from the top-left keeps the new anchor", async ({ page }) => {
  await open(page);
  await closeBurrows(page);
  const root = card(page, rootId);
  const before = await root.boundingBox();
  if (!before) throw new Error("no card");

  // Edge and corner controls wake on hover.
  await root.hover();
  const handle = page.locator(".react-flow__resize-control.top.left").first();
  const from = await handle.boundingBox();
  if (!from) throw new Error("no resize handle");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x - 40, from.y - 20, { steps: 8 });
  await page.mouse.up();

  const resized = await root.boundingBox();
  if (!resized) throw new Error("no card");
  expect(resized.x).toBeLessThan(before.x - 20);
  expect(resized.width).toBeGreaterThan(before.width + 20);

  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(baseCount);
  const reloaded = await card(page, rootId).boundingBox();
  if (!reloaded) throw new Error("no card");
  expect(Math.abs(reloaded.x - resized.x)).toBeLessThan(2);
  expect(Math.abs(reloaded.width - resized.width)).toBeLessThan(2);
});

// React Flow's auto-pan is the only thing that lets a drag reach past the edge.
test("dragging a card against the edge pans the camera", async ({ page }) => {
  await open(page);
  const before = await viewportMatrix(page);
  const from = await head(page, rootId);

  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(8, 8, { steps: 12 });
  // Hold inside the edge zone: auto-pan repeats on animation frames.
  for (let i = 0; i < 12; i++) {
    await page.mouse.move(8 + (i % 2), 8, { steps: 2 });
    await page.waitForTimeout(50);
  }
  const during = await viewportMatrix(page);
  await page.mouse.up();

  expect(Math.abs(during.x - before.x) + Math.abs(during.y - before.y)).toBeGreaterThan(20);
});
