import { expect, test } from "@playwright/test";
import { addCard, clearTts, removeCardsWithMarkdown, resetDemoBurrow } from "./db.ts";
import { fixtureBurrow } from "./fixtures.ts";
import { baseCount, open, signIn } from "./helpers.ts";
import { MOCK_TTS_KEY, MOCK_TTS_URL } from "./mock-tts.ts";

test.beforeEach(() => resetDemoBurrow());

const startRecap = async (page: import("@playwright/test").Page) => {
  await page.getByTestId("toolbar-catch-up").click();
  await expect(page.getByTestId("recaps")).toBeVisible();
  await page.getByTestId("recap-start").click();
};

test("catch up opens the sidebar before starting, then shows progress, player and transcript", async ({
  page,
}) => {
  await open(page);

  // The toolbar only opens the sidebar; starting lives in the sidebar.
  await page.getByTestId("toolbar-catch-up").click();
  await expect(page.getByTestId("recaps")).toBeVisible();
  await expect(page.getByTestId("recap-start-card")).toContainText("whole burrow");
  await expect(page.getByTestId("recap-progress")).toHaveCount(0);

  await page.getByTestId("recap-start").click();
  await expect(page.getByTestId("recap-progress")).toBeVisible();
  const player = page.getByTestId("recap-player");
  await expect(player).toBeVisible({ timeout: 30_000 });
  await expect(player).toHaveAttribute("src", /\/audio$/);

  await page.getByTestId("recap-transcript").locator("summary").click();
  await expect(page.getByTestId("recap-transcript")).toContainText(
    "So what is TCP actually doing when the network gets busy?",
  );
  await expect(page.getByTestId("recap-transcript")).toContainText(
    "It probes for room, then backs off",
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

test("catch up asks for speech when missing, then opens the sidebar", async ({ page }) => {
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
  await expect(page.getByTestId("recaps")).toBeVisible();
  await page.getByTestId("recap-start").click();
  await expect(page.getByTestId("recap-player")).toBeVisible({ timeout: 30_000 });
});

test("reopening catch up during a run shows progress, never starts another", async ({
  page,
}) => {
  addCard("zzrecapslow");
  await open(page, baseCount + 1);
  let starts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/recaps$/.test(request.url())) starts += 1;
  });

  await page.getByTestId("toolbar-catch-up").click();
  await expect(page.getByTestId("recaps")).toBeVisible();
  await page.getByTestId("recap-start").click();
  await expect(page.getByTestId("recap-progress")).toBeVisible();

  // Leave the sheet while the job runs, then open it from the toolbar again.
  await page.getByTestId("close-recaps").click();
  await expect(page.getByTestId("recaps")).toHaveCount(0);
  await page.getByTestId("toolbar-catch-up").click();
  await expect(page.getByTestId("recaps")).toBeVisible();
  await expect(page.getByTestId("recap-progress")).toBeVisible();
  expect(starts).toBe(1);
  // Let the slow job finish so the next spec starts from a quiet server.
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
      ? route.fulfill({ status: 409, json: { error: "A recap is already being made." } })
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
  const list = async () =>
    (await (
      await page.request.get(`/api/burrows/${fixtureBurrow.id}/recaps`)
    ).json()) as { recaps: { id: string; state: string }[] };
  const failed = await list();
  expect(failed.recaps).toHaveLength(1);

  const retried = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/recaps\/[^/]+\/retry$/.test(response.url()) &&
      response.status() === 202,
  );
  await page.getByTestId("recap-retry").click();
  await retried;
  await expect(page.getByTestId("recap-error")).toBeVisible({ timeout: 30_000 });

  // A retry is the same row, not another entry beside the old failure.
  const again = await list();
  expect(again.recaps).toHaveLength(1);
  expect(again.recaps[0].id).toBe(failed.recaps[0].id);
  await expect(page.locator('[data-testid^="recap-row-"]')).toHaveCount(0);
});

test("retrying in place turns the failed card into the player", async ({ page }) => {
  addCard("zzrecapblock");
  await open(page, baseCount + 1);
  await startRecap(page);

  await expect(page.getByTestId("recap-error")).toBeVisible({ timeout: 30_000 });
  const list = async () =>
    (await (
      await page.request.get(`/api/burrows/${fixtureBurrow.id}/recaps`)
    ).json()) as { recaps: { id: string; state: string }[] };
  const failed = await list();
  expect(failed.recaps).toHaveLength(1);

  // Remove the card that made the first attempt fail; retry re-reads the burrow.
  removeCardsWithMarkdown("zzrecapblock");
  await page.getByTestId("recap-retry").click();
  await expect(page.getByTestId("recap-progress")).toBeVisible();
  await expect(page.getByTestId("recap-player")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("recap-error")).toHaveCount(0);
  await expect(page.locator('[data-testid^="recap-row-"]')).toHaveCount(0);

  const ready = await list();
  expect(ready.recaps).toHaveLength(1);
  expect(ready.recaps[0]).toMatchObject({ id: failed.recaps[0].id, state: "ready" });
});
