import { expect, test } from "@playwright/test";
import { fixtureBurrow, fixtureNodes } from "./fixtures.ts";
import {
  CARD_GAP,
  CARD_HEIGHT,
  CARD_WIDTH,
  CHILD_ROW_OFFSET,
  NODE_STEP,
} from "@burrowai/types";
import { readNodeRow, readViewport, resetDemoBurrow } from "./db.ts";
import {
  ask,
  burrowNodes,
  card,
  closeBurrows,
  drag,
  head,
  open,
  rootId,
  signInContext,
  viewportMatrix,
} from "./helpers.ts";

test.beforeEach(() => resetDemoBurrow());

test("a drag writes flow coordinates that stay put across reloads", async ({ page }) => {
  await open(page);
  // Compare boxes with the same sidebar state before and after reload.
  await closeBurrows(page);
  const before = await card(page, rootId).boundingBox();
  if (!before) throw new Error("no card");

  await drag(page, await head(page), 90, 60);
  const after = await card(page, rootId).boundingBox();
  if (!after) throw new Error("no card");
  expect(after.x - before.x).toBeGreaterThan(50);

  // Flow coordinates are what the DB holds: not screen pixels.
  await expect.poll(() => readNodeRow(rootId)?.position_x ?? 0).toBeGreaterThan(50);
  const saved = readNodeRow(rootId)!;
  expect(saved.position_y).toBeGreaterThan(20);

  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  const reloaded = await card(page, rootId).boundingBox();
  if (!reloaded) throw new Error("no card");

  // Same camera + same flow position ⇒ same box, with no fit-on-load. React
  // Flow re-measures on mount, so allow a couple of sub-pixel points.
  expect(Math.abs(reloaded.x - after.x)).toBeLessThan(6);
  expect(Math.abs(reloaded.y - after.y)).toBeLessThan(6);
  expect(readNodeRow(rootId)!.position_x).toBeCloseTo(saved.position_x, 2);

  // A second reload is identical: nothing drifts.
  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  const again = await card(page, rootId).boundingBox();
  // Still static on the second load: no drift beyond the node re-measure.
  expect(Math.abs(again!.x - reloaded.x)).toBeLessThan(4);
  expect(Math.abs(again!.y - reloaded.y)).toBeLessThan(4);
});

test("a new card lands below-right and stacks siblings downward", async ({ page }) => {
  await open(page);
  // node_why has no children yet, so the first child tests the parent-relative
  // offset and the second tests stacking under its sibling.
  const parentId = "node_why";
  const parentRow = readNodeRow(parentId)!;
  const first = await ask(page, "What comes next?", parentId);
  const firstId = (await first.getAttribute("data-testid"))!.replace("card-", "");
  const firstRow = readNodeRow(firstId)!;
  const idealX = parentRow.position_x + NODE_STEP;
  const idealY = parentRow.position_y + CHILD_ROW_OFFSET;

  // The ideal slot is occupied by node_cubic, so the server drops the child
  // lower instead of covering it.
  expect(firstRow.position_x).toBe(idealX);
  expect(firstRow.position_y).toBeGreaterThan(idealY);
  for (const node of fixtureNodes) {
    const overlaps =
      Math.abs(node.position.y - firstRow.position_y) < CARD_HEIGHT &&
      Math.abs(node.position.x - firstRow.position_x) < CARD_WIDTH;
    expect(overlaps).toBe(false);
  }

  // A second child stacks under the first, not beside it on the same row.
  await expect(first).toHaveAttribute("data-status", "answered");
  const secondAsk = await page.request.post("/api/ask", {
    data: {
      parentId,
      burrowId: fixtureBurrow.id,
      origin: { question: "zzstack second" },
    },
  });
  expect(secondAsk.ok()).toBe(true);
  await secondAsk.text();
  const secondNode = (await burrowNodes(page)).find(
    (node) => node.origin.question === "zzstack second",
  );
  const secondRow = readNodeRow(secondNode!.id)!;
  expect(secondRow.position_x).toBe(firstRow.position_x);
  expect(secondRow.position_y).toBe(firstRow.position_y + CARD_HEIGHT + CARD_GAP);
});

test("the shared camera is written on move end and restored verbatim", async ({ page }) => {
  await open(page);
  const start = readViewport();

  const pane = await page.locator(".react-flow__pane").boundingBox();
  if (!pane) throw new Error("no pane");
  await drag(page, { x: pane.x + 60, y: pane.y + pane.height - 90 }, -160, 50);

  await expect.poll(() => readViewport().x).not.toBe(start.x);
  await page.waitForTimeout(500);
  const saved = readViewport();

  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  await expect.poll(async () => (await viewportMatrix(page)).x).toBeCloseTo(saved.x, 0);
  const matrix = await viewportMatrix(page);
  expect(matrix.y).toBeCloseTo(saved.y, 0);
  expect(matrix.scale).toBeCloseTo(saved.zoom, 2);
});

// Nothing is kept in the browser: a clean context must land on the same camera.
test("a clean browser lands on the stored camera with no local state", async ({ page, browser }) => {
  await open(page);
  const start = readViewport();

  const pane = await page.locator(".react-flow__pane").boundingBox();
  if (!pane) throw new Error("no pane");
  await drag(page, { x: pane.x + 60, y: pane.y + pane.height - 90 }, -150, 60);
  await expect.poll(() => readViewport().x).not.toBe(start.x);
  await page.waitForTimeout(500);
  const saved = readViewport();

  const context = await browser.newContext({ baseURL: "http://localhost:5173" });
  const clean = await context.newPage();
  await signInContext(context);
  await clean.goto("/app");
  await expect(clean.locator(".react-flow__node")).toHaveCount(4);

  const matrix = await viewportMatrix(clean);
  expect(matrix.x).toBeCloseTo(saved.x, 0);
  expect(matrix.y).toBeCloseTo(saved.y, 0);
  expect(matrix.scale).toBeCloseTo(saved.zoom, 2);
  expect(await clean.evaluate(() => localStorage.length)).toBe(0);
  await context.close();
});
