import { devices, expect, test } from "@playwright/test";
import { resetDemoBurrow } from "./db.ts";
import { open } from "./helpers.ts";

// One separator between every pair of items, never leading or trailing.
const expectSeparatedItems = async (page: import("@playwright/test").Page) => {
  const shape = await page.locator(".db-toolbar-group").evaluate((group) => {
    const slots = [...group.children].map((child) => (child as HTMLElement).dataset.slot ?? "item");
    return {
      slots,
      separators: slots.filter((slot) => slot === "separator").length,
    };
  });
  // items + (items - 1) separators.
  expect(shape.separators).toBe(shape.slots.length - shape.separators - 1);
  expect(shape.slots[0]).not.toBe("separator");
  expect(shape.slots.at(-1)).not.toBe("separator");
  expect(shape.slots.join(" ")).not.toContain("separator separator");
};

const { defaultBrowserType: _browser, ...iphone13 } = devices["iPhone 13"];

test.beforeEach(() => resetDemoBurrow());

test("the desktop toolbar is one continuous pill", async ({ page }) => {
  await open(page);
  await expect(page.locator(".db-toolbar-group")).toHaveCount(1);

  const fit = await page.getByRole("button", { name: "Fit" }).boundingBox();
  const palette = await page.getByTestId("open-palette").boundingBox();
  if (!fit || !palette) throw new Error("missing toolbar item");
  expect(palette.x - (fit.x + fit.width)).toBeLessThanOrEqual(10);
  await expectSeparatedItems(page);
});

test("the toolbar starts with catch up, then the sidebar toggle and new burrow", async ({ page }) => {
  await open(page);
  const order = await page.locator(".db-toolbar-group").evaluate((group) =>
    [...group.querySelectorAll("[data-testid]")]
      .filter((element) => element.getAttribute("data-testid") !== null)
      .slice(0, 3)
      .map((element) => element.getAttribute("data-testid")),
  );
  // Catch up leads because it is the burrow's main action, and speech is seeded.
  expect(order).toEqual(["toolbar-catch-up", "open-burrows", "toolbar-new-burrow"]);

  await page.getByTestId("toolbar-new-burrow").click();
  await expect(page.getByTestId("new-burrow-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("new-burrow-dialog")).toHaveCount(0);
});

test.describe("mobile", () => {
  test.use(iphone13);

  test("the toolbar clears the safe area and stays one pill", async ({ page }) => {
    await open(page);
    await page.addStyleTag({
      content: ":root{--db-safe-top:59px;--db-safe-right:0px;--db-safe-left:0px}",
    });

    const box = await page.getByTestId("toolbar").boundingBox();
    if (!box) throw new Error("no toolbar");
    expect(box.y).toBeGreaterThanOrEqual(59 + 8 - 1);
    await expect(page.locator(".db-toolbar-group")).toHaveCount(1);
    await expectSeparatedItems(page);
  });
});
