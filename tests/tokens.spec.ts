import { expect, test } from "@playwright/test";
import { resetDemoBurrow } from "./db.ts";
import { ask, burrowNodes, card, open, rootId } from "./helpers.ts";

test.beforeEach(() => resetDemoBurrow());

test("provider usage renders the lineage size on a card", async ({ page }) => {
  await open(page);
  await expect(card(page, rootId).getByTestId(`tokens-${rootId}`)).toHaveText("ctx 4.8k");
});

test("a provider without usage renders no strip and stores no size", async ({ page }) => {
  await open(page);
  const created = await ask(page, "zznotokens explain the congestion window");
  await expect(created).toHaveAttribute("data-status", "answered", { timeout: 20000 });
  const id = (await created.getAttribute("data-testid"))!.replace("card-", "");

  await expect(created.getByTestId(`tokens-${id}`)).toHaveCount(0);
  const saved = (await burrowNodes(page)).find((node) => node.id === id);
  expect(saved?.ctxTokens).toBeUndefined();
});
