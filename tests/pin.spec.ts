import { expect, test } from "@playwright/test";
import { resetDemoBurrow } from "./db.ts";
import { baseCount, burrowNodes, open, rootId } from "./helpers.ts";

test.beforeEach(() => resetDemoBurrow());

const storedPinned = async (page: import("@playwright/test").Page) =>
  (await burrowNodes(page)).find((card) => card.id === rootId)?.pinned;

test("a pin that cannot reach the server reverts and says so", async ({ page }) => {
  await open(page);
  const card = page.getByTestId(`card-${rootId}`);
  await page.route("**/api/nodes/*", (route) =>
    route.request().method() === "PATCH" ? route.abort() : route.continue(),
  );

  await page.getByTestId(`pin-${rootId}`).click();

  await expect(card).toHaveAttribute("data-pinned", "false");
  await expect(page.locator("[data-sonner-toast]")).toContainText("Could not update the pin.");
});

test("pinning a card persists, and unpinning restores it", async ({ page }) => {
  await open(page);
  const pinButton = page.getByTestId(`pin-${rootId}`);
  const card = page.getByTestId(`card-${rootId}`);

  await expect(card).toHaveAttribute("data-pinned", "false");
  await pinButton.click();
  await expect(card).toHaveAttribute("data-pinned", "true");
  await expect(pinButton).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => storedPinned(page)).toBe(true);

  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(baseCount);
  await expect(page.getByTestId(`card-${rootId}`)).toHaveAttribute("data-pinned", "true");

  await page.getByTestId(`pin-${rootId}`).click();
  await expect(page.getByTestId(`card-${rootId}`)).toHaveAttribute("data-pinned", "false");
  await expect.poll(() => storedPinned(page)).toBe(false);
});
