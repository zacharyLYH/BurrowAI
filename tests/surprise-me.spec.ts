import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resetDemoBurrow } from "./db.ts";
import { cards, open } from "./helpers.ts";

test.beforeEach(() => resetDemoBurrow());

test("the serving nginx CSP allows the Wikipedia Action API", () => {
  const config = readFileSync("deploy/nginx.conf", "utf8");
  expect(config).toMatch(/connect-src [^;]*https:\/\/en\.wikipedia\.org/);
});

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "api-user-agent",
  "access-control-allow-methods": "GET",
  "access-control-expose-headers": "retry-after",
};

// One stub, one list, one readable article. The scorer must skip the first two.
const wikipedia = {
  query: {
    pages: [
      {
        title: "Little Stub",
        description: "",
        extract: "A very short stub.",
        fullurl: "https://en.wikipedia.org/wiki/Little_Stub",
      },
      {
        title: "List of Cornish dialect words",
        description: "",
        extract: "A list of words. ".repeat(20),
        fullurl: "https://en.wikipedia.org/wiki/List_of_Cornish_dialect_words",
      },
      {
        title: "Sicilian Baroque",
        description: "Baroque architectural style from Sicily",
        extract:
          "Sicilian Baroque is the distinctive form of Baroque architecture which evolved on the island of Sicily in the seventeenth and eighteenth centuries. It is recognisable by its flamboyant decoration, its curved facades and its elaborate balconies and staircases.",
        fullurl: "https://en.wikipedia.org/wiki/Sicilian_Baroque",
        pageviews: { "2026-12-01": 4200 },
      },
    ],
  },
};

const mockWikipedia = (page: Page, delayMs = 0) =>
  page.route("https://en.wikipedia.org/w/api.php**", async (route) => {
    if (route.request().method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: CORS });
    }
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return route.fulfill({ json: wikipedia, headers: CORS });
  });

const openRandom = async (page: Page) => {
  await page.getByTestId("new-burrow").click();
  await page.getByTestId("new-burrow-tab-random").click();
  await expect(page.getByTestId("surprise-me")).toBeVisible();
};

test("starts from the best Wikipedia candidate", async ({ page }) => {
  await mockWikipedia(page);
  await open(page);
  await openRandom(page);
  await page.getByTestId("surprise-me").click();

  await expect(page.getByTestId("new-burrow-dialog")).toHaveCount(0, { timeout: 10000 });
  await expect(cards(page)).toHaveCount(1);
  const origin = page.locator('[data-testid^="origin-"]');
  await expect(origin).toContainText('Wikipedia: "Sicilian Baroque"');
  await expect(origin).toContainText(
    "(Source: https://en.wikipedia.org/wiki/Sicilian_Baroque)",
  );
  await expect(origin).not.toContainText("Little Stub");
});

test("shows alive while Wikipedia is slow", async ({ page }) => {
  await mockWikipedia(page, 4500);
  await open(page);
  await openRandom(page);
  await page.getByTestId("surprise-me").click();

  await expect(page.getByTestId("surprise-me")).toContainText("Finding a topic…");
  await expect(page).toHaveScreenshot("surprise-me-loading.png", { animations: "disabled" });
  await expect(page.getByTestId("surprise-me")).toContainText("Still looking…", {
    timeout: 6000,
  });
  await expect(page).toHaveScreenshot("surprise-me-slow.png", { animations: "disabled" });
  // The slow request still lands: the dialog closes and the root appears.
  await expect(page.getByTestId("new-burrow-dialog")).toHaveCount(0, { timeout: 15000 });
  await expect(cards(page)).toHaveCount(1);
});

test("surfaces a busy Wikipedia as an inline error", async ({ page }) => {
  await page.route("https://en.wikipedia.org/w/api.php**", (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: CORS })
      : route.fulfill({
          status: 429,
          headers: { ...CORS, "retry-after": "2" },
          body: "",
        }),
  );
  await open(page);
  await openRandom(page);
  await page.getByTestId("surprise-me").click();

  await expect(page.getByTestId("surprise-me-error")).toContainText("Wikipedia is busy");
  await expect(page.getByTestId("surprise-me")).toBeDisabled();
  await expect(page).toHaveScreenshot("surprise-me-busy.png", { animations: "disabled" });
  await expect(page.getByTestId("surprise-me")).toBeEnabled({ timeout: 4000 });
});
