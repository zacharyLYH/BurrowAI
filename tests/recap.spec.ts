import { expect, test } from "@playwright/test";
import { addCard, clearTts, resetDemoBurrow } from "./db.ts";
import { baseCount, open, signIn } from "./helpers.ts";
import { MOCK_TTS_KEY, MOCK_TTS_URL } from "./mock-tts.ts";

test.beforeEach(() => resetDemoBurrow());

const startRecap = async (page: import("@playwright/test").Page) => {
  await page.getByTestId("toolbar-catch-up").click();
  await page.getByTestId("recap-confirm-start").click();
  await expect(page.getByTestId("recaps")).toBeVisible();
};

test("catch up confirms the whole burrow, then shows progress, player and transcript", async ({
  page,
}) => {
  await open(page);

  // Catch up explains itself and waits for an explicit acknowledgment.
  await page.getByTestId("toolbar-catch-up").click();
  await expect(page.getByTestId("recap-confirm")).toBeVisible();
  await expect(page.getByTestId("recap-confirm")).toContainText("whole burrow");
  await expect(page.getByTestId("recap-confirm")).toContainText("4 cards");
  await page.getByTestId("recap-confirm-cancel").click();
  await expect(page.getByTestId("recaps")).toHaveCount(0);

  await startRecap(page);
  await expect(page.getByTestId("recap-progress")).toBeVisible();
  const player = page.getByTestId("recap-player");
  await expect(player).toBeVisible({ timeout: 30_000 });
  await expect(player).toHaveAttribute("src", /\/audio$/);

  await page.getByTestId("recap-transcript").locator("summary").click();
  await expect(page.getByTestId("recap-transcript")).toContainText(
    "TCP reads loss as pressure",
  );
  await expect(page.getByTestId("recap-error")).toHaveCount(0);

  // A second generation is a new audio; the first stays in the earlier list.
  await page.getByTestId("recap-create").click();
  const earlier = page.locator('[data-testid^="recap-row-"]');
  await expect(earlier).toHaveCount(1, { timeout: 30_000 });
  await expect(player).toBeVisible();

  const earlierId = (await earlier.first().getAttribute("data-testid"))!.replace("recap-row-", "");
  await earlier.first().click();
  await expect(player).toHaveAttribute("src", new RegExp(`${earlierId}/audio$`));
  await expect(page.getByTestId("recap-download")).toHaveAttribute(
    "href",
    new RegExp(`${earlierId}/audio$`),
  );
});

test("catch up is always visible; it asks for speech, then confirms", async ({ page }) => {
  clearTts();
  await signIn(page);
  const settingsLoaded = page.waitForResponse((response) =>
    response.url().includes("/api/settings"),
  );
  await page.goto("/app");
  await settingsLoaded;
  await expect(page.locator(".react-flow__node")).toHaveCount(baseCount);
  await expect(page.getByTestId("toolbar-catch-up")).toBeVisible();

  await page.getByTestId("toolbar-catch-up").click();
  await expect(page.getByTestId("recap-speech-prompt")).toBeVisible();
  await expect(page.getByTestId("recap-speech-prompt")).toContainText("two-host podcast");
  await page.getByTestId("recap-speech-settings").click();
  await expect(page.getByTestId("settings")).toBeVisible();
  await expect(page.getByTestId("settings-section-providers")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(page.getByTestId("tts-base-url")).toBeVisible();

  await page.getByTestId("tts-base-url").fill(MOCK_TTS_URL);
  await page.getByTestId("tts-model").fill("kokoro");
  await page.getByTestId("tts-api-key").fill(MOCK_TTS_KEY);
  await page.getByTestId("tts-save").click();
  await expect(page.getByTestId("tts-key-saved")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings")).toHaveCount(0);

  await page.getByTestId("toolbar-catch-up").click();
  await expect(page.getByTestId("recap-confirm")).toBeVisible();
  await page.getByTestId("recap-confirm-start").click();
  await expect(page.getByTestId("recaps")).toBeVisible();
  await expect(page.getByTestId("recap-player")).toBeVisible({ timeout: 30_000 });
});

test("a recap that cannot reach the server shows the failure", async ({ page }) => {
  await open(page);
  await page.route(/\/api\/burrows\/[^/]+\/recaps$/, (route) => route.abort());
  await startRecap(page);

  await expect(page.getByTestId("recap-error")).toContainText("Could not reach the server");
});

test("a recap list that cannot be read says so", async ({ page }) => {
  await open(page);
  await page.route(/\/api\/burrows\/[^/]+\/recaps$/, (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 409, json: { error: "A recap is already generating." } })
      : route.abort(),
  );
  await startRecap(page);

  await expect(page.getByTestId("recap-load-error")).toContainText(
    "Could not reach the server",
  );
});

test("a failed recap shows its error and can be retried", async ({ page }) => {
  addCard("zzrecapblock");
  await open(page, baseCount + 1);
  await startRecap(page);

  await expect(page.getByTestId("recap-error")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("recap-error")).toContainText("Recap failed review");

  const retried = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/recaps$/.test(response.url()) &&
      response.status() === 202,
  );
  await page.getByTestId("recap-retry").click();
  await retried;
  await expect(page.getByTestId("recap-error")).toBeVisible({ timeout: 30_000 });
});
