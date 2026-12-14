import { expect, test } from "@playwright/test";
import { readNodeRow, resetDemoBurrow } from "./db.ts";
import { ask, card, cards, menu, open, rootId } from "./helpers.ts";

test.beforeEach(() => resetDemoBurrow());

test("rename inline and persist it on the server", async ({ page }) => {
  await open(page);
  await menu(page, rootId);
  await page.getByTestId(`rename-${rootId}`).click();

  const input = page.getByTestId(`rename-input-${rootId}`);
  await expect(input).toBeVisible();
  await input.fill("TCP, renamed");
  await input.press("Enter");

  await expect(card(page, rootId).locator(".db-card-title")).toHaveText("TCP, renamed");
  await expect.poll(() => readNodeRow(rootId)?.title).toBe("TCP, renamed");

  await page.reload();
  await expect(card(page, rootId).locator(".db-card-title")).toHaveText("TCP, renamed");
});

test("renaming a card mid-answer keeps the new title when it settles", async ({ page }) => {
  await open(page);
  const answeringCard = await ask(page, "What is additive increase?");
  await expect(answeringCard).toHaveAttribute("data-status", "pending");
  const answeringCardId = (await answeringCard.getAttribute("data-testid"))!.replace(
    "card-",
    "",
  );

  await menu(page, answeringCardId);
  await page.getByTestId(`rename-${answeringCardId}`).click();
  const renameField = page.getByTestId(`rename-input-${answeringCardId}`);
  await renameField.fill("My own title");
  await renameField.press("Enter");
  await expect(card(page, answeringCardId).locator(".db-card-title")).toHaveText(
    "My own title",
  );

  await expect(card(page, answeringCardId)).toHaveAttribute("data-status", "answered", {
    timeout: 15000,
  });
  // The run settles its own fields; a title the user typed is not one of them.
  await expect(card(page, answeringCardId).locator(".db-card-title")).toHaveText(
    "My own title",
  );
  expect(readNodeRow(answeringCardId)?.title).toBe("My own title");
});

test("delete removes the node and its descendants, undo restores them", async ({ page }) => {
  await open(page);
  await menu(page, rootId);
  await page.getByTestId(`delete-${rootId}`).click();

  await expect(cards(page)).toHaveCount(0);
  await expect(page.getByText(/Node deleted/)).toBeVisible();
  expect(readNodeRow(rootId)?.deleted_at).not.toBeNull();

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(cards(page)).toHaveCount(4, { timeout: 10000 });
  await expect.poll(() => readNodeRow(rootId)?.deleted_at).toBeNull();
  await expect(card(page, "node_why")).toBeVisible();
});

test("a failed delete keeps the node and its descendants and says so", async ({ page }) => {
  await open(page);
  await page.route(`**/api/nodes/${rootId}`, (route) =>
    route.request().method() === "DELETE"
      ? route.fulfill({ status: 500, body: "boom" })
      : route.continue(),
  );
  await menu(page, rootId);
  await page.getByTestId(`delete-${rootId}`).click();

  await expect(page.getByText("Could not delete the card.")).toBeVisible();
  await expect(cards(page)).toHaveCount(4);
});

test("deleting a single child leaves the root in place", async ({ page }) => {
  await open(page);
  await menu(page, "node_why");
  await page.getByTestId("delete-node_why").click();

  await expect(cards(page)).toHaveCount(3);
  await expect(card(page, rootId)).toBeVisible();
  await expect(card(page, "node_why")).toHaveCount(0);
});
