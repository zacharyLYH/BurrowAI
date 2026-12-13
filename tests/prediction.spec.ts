import { expect, test } from "@playwright/test";
import { resetDemoBurrow } from "./db.ts";
import {
  baseCount,
  burrowNodes,
  card,
  cards,
  open,
  openDrawer,
  openPassageAsk,
  rootId,
  selectPassage,
} from "./helpers.ts";

test.beforeEach(() => resetDemoBurrow());

const prediction = "I expect the sender to back off after every loss.";
const gapText = "Your prediction got the main idea.";

const openPanel = async (page: import("@playwright/test").Page, id: string) => {
  const toggle = page.getByTestId(`prediction-toggle-${id}`);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
};

test("a child prediction streams its gap and survives reload", async ({ page }) => {
  await open(page);
  const input = await openDrawer(card(page, rootId));
  await input.fill("Why double per RTT?");
  await page.getByTestId(`drawer-prediction-${rootId}-toggle`).click();
  await page.getByTestId(`drawer-prediction-${rootId}`).fill(prediction);
  await page.getByTestId(`drawer-send-${rootId}`).click();

  await expect(cards(page)).toHaveCount(baseCount + 1);
  const created = cards(page).last();
  const id = (await created.getAttribute("data-testid"))!.replace("card-", "");

  await expect(page.getByTestId(`prediction-${id}`)).toBeVisible();
  await expect(page.getByTestId(`prediction-text-${id}`)).toHaveCount(0);
  await openPanel(page, id);
  await expect(page.getByTestId(`prediction-text-${id}`)).toHaveText(prediction);
  await expect(created).toHaveAttribute("data-status", "answered", { timeout: 15000 });
  const gap = page.getByTestId(`prediction-gap-${id}`);
  await expect(gap).toContainText(gapText);

  // The canvas must not steal the wheel over the prediction's scroll area.
  await gap.evaluate((element) => {
    element.style.maxHeight = "40px";
  });
  await gap.hover();
  await page.mouse.wheel(0, 200);
  await expect.poll(() => gap.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

  await page.getByTestId(`prediction-toggle-${id}`).click();
  await expect(page.getByTestId(`prediction-text-${id}`)).toHaveCount(0);
  await expect(page.getByTestId(`prediction-gap-${id}`)).toHaveCount(0);
  await page.getByTestId(`prediction-toggle-${id}`).click();
  await expect(page.getByTestId(`prediction-text-${id}`)).toBeVisible();

  await page.reload();
  await expect(card(page, id)).toHaveAttribute("data-status", "answered", { timeout: 15000 });
  await expect(page.getByTestId(`prediction-${id}`)).toBeVisible();
  await openPanel(page, id);
  await expect(page.getByTestId(`prediction-gap-${id}`)).toContainText(gapText);

  const saved = (await burrowNodes(page)).find((node) => node.id === id);
  expect(saved?.prediction).toBe(prediction);
  expect(saved?.gap).toContain(gapText);
});

test("a new burrow's root ask can carry a prediction", async ({ page }) => {
  await open(page);
  await page.getByTestId("new-burrow").click();
  await page.getByTestId("new-burrow-input").fill("What is congestion control?");
  await page.getByTestId("new-burrow-prediction-toggle").click();
  await page.getByTestId("new-burrow-prediction").fill(prediction);
  await page.getByTestId("new-burrow-submit").click();

  await expect(page.getByTestId("new-burrow-dialog")).toHaveCount(0);
  await expect(cards(page)).toHaveCount(1);
  const created = cards(page).first();
  const id = (await created.getAttribute("data-testid"))!.replace("card-", "");
  await expect(created).toHaveAttribute("data-status", "answered", { timeout: 15000 });
  await openPanel(page, id);
  await expect(page.getByTestId(`prediction-text-${id}`)).toHaveText(prediction);
  await expect(page.getByTestId(`prediction-gap-${id}`)).toContainText(gapText);
});

test("a selection ask can carry a prediction", async ({ page }) => {
  await open(page);
  await selectPassage(page, rootId, 40);
  await openPassageAsk(page);
  await page.getByTestId("ask-input").fill("What does this passage imply?");
  await page.getByTestId("ask-prediction-toggle").click();
  await page.getByTestId("ask-prediction").fill(prediction);
  await page.getByTestId("ask-submit").click();

  await expect(cards(page)).toHaveCount(baseCount + 1);
  const created = cards(page).last();
  const id = (await created.getAttribute("data-testid"))!.replace("card-", "");
  await expect(created).toHaveAttribute("data-status", "answered", { timeout: 15000 });
  await openPanel(page, id);
  await expect(page.getByTestId(`prediction-text-${id}`)).toHaveText(prediction);
  await expect(page.getByTestId(`prediction-gap-${id}`)).toContainText(gapText);
});

test("a failed gap marks the node failed and retry reruns the ask", async ({ page }) => {
  await open(page);
  const input = await openDrawer(card(page, rootId));
  await input.fill("Why double per RTT?");
  await page.getByTestId(`drawer-prediction-${rootId}-toggle`).click();
  await page.getByTestId(`drawer-prediction-${rootId}`).fill("zzgapfail");
  await page.getByTestId(`drawer-send-${rootId}`).click();

  await expect(cards(page)).toHaveCount(baseCount + 1);
  const created = cards(page).last();
  const id = (await created.getAttribute("data-testid"))!.replace("card-", "");
  await expect(created).toHaveAttribute("data-status", "failed", { timeout: 15000 });
  await expect(created.getByText("Failed: Gap model failed")).toBeVisible();
  await openPanel(page, id);
  await expect(page.getByTestId(`prediction-text-${id}`)).toHaveText("zzgapfail");

  await page.getByTestId(`retry-${id}`).click();
  await expect(created).toHaveAttribute("data-status", "answered", { timeout: 15000 });
  await expect(page.getByTestId(`prediction-gap-${id}`)).toContainText(gapText);
});

test("an ask without a prediction has no attachment", async ({ page }) => {
  await open(page);
  const input = await openDrawer(card(page, rootId));
  await input.fill("What is additive increase?");
  await page.getByTestId(`drawer-send-${rootId}`).click();
  await expect(cards(page).last()).toHaveAttribute("data-status", "answered", { timeout: 15000 });
  await expect(cards(page).last().locator('[data-testid^="prediction-"]')).toHaveCount(0);
});
