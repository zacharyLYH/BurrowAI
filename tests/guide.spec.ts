import { fileURLToPath } from "node:url";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { resetDemoBurrow } from "./db.ts";
import {
  baseCount,
  card,
  cards,
  drag,
  head,
  open,
  openDrawer,
  openPassageAsk,
  rootId,
  selectPassage,
  signIn,
} from "./helpers.ts";
import { PDF_BYTES } from "./mock-provider.ts";

test.skip(process.env.WALKTHROUGH !== "1", "run npm run walkthrough");

const PUBLIC_DIR = fileURLToPath(new URL("../apps/web/public/", import.meta.url));
const VIEWPORT = { width: 1280, height: 720 } as const;

const fit = async (page: Page) => {
  await page.getByTestId("toolbar").getByRole("button", { name: "Fit" }).click();
  await page.waitForTimeout(400);
};

const scribble = async (page: Page) => {
  await page.getByTestId("tools.draw").click();
  const canvas = page.locator('[data-testid="drawing-canvas"] .tl-canvas');
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("no drawing canvas");
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(200);
};

const pulse = async (page: Page, target: Locator) => {
  await target.evaluate((element) => element.setAttribute("data-walkthrough-pulse", ""));
  await page.waitForTimeout(500);
  await target.evaluate((element) => element.removeAttribute("data-walkthrough-pulse"));
};

const idOf = async (locator: Locator) => {
  const testId = await locator.getAttribute("data-testid");
  if (!testId?.startsWith("card-")) throw new Error("not a card");
  return testId.slice("card-".length);
};

// Records one short tour clip: a fresh page, the run, then a poster and the
// webm saved into public/ where the landing page reads them.
const record = async (
  browser: Browser,
  baseURL: string | undefined,
  name: string,
  run: (page: Page) => Promise<void>,
) => {
  resetDemoBurrow();
  const context = await browser.newContext({
    baseURL,
    viewport: VIEWPORT,
    recordVideo: { dir: `test-results/guide-${name}`, size: VIEWPORT },
  });
  const page = await context.newPage();
  await signIn(page);
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await page.addStyleTag({
    content:
      "[data-walkthrough-pulse]{outline:3px solid #10b981;outline-offset:3px;border-radius:8px}",
  });

  await run(page);

  await page.screenshot({ path: `${PUBLIC_DIR}${name}-poster.png` });
  const video = page.video();
  await page.close();
  await video?.saveAs(`${PUBLIC_DIR}${name}.webm`);
  await context.close();
};

test("records guide-ask", async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  await record(browser, baseURL, "guide-ask", async (page) => {
    await page.goto("/app?burrow=burrow_second");
    await expect(page.getByTestId("empty-canvas")).toBeVisible();
    await page.getByTestId("empty-new-burrow").click();
    await expect(page.getByTestId("new-burrow-dialog")).toBeVisible();
    const input = page.getByTestId("new-burrow-input");
    await input.click();
    await input.pressSequentially("How does TCP congestion control work?", { delay: 55 });
    await page.waitForTimeout(500);
    await page.getByTestId("new-burrow-submit").click();

    await expect(cards(page)).toHaveCount(1);
    const root = cards(page).last();
    await expect(root).toHaveAttribute("data-status", "answered", { timeout: 20_000 });
    const id = await idOf(root);
    await page.waitForTimeout(600);

    // Upload a real file, then draw and upload a sketch.
    await openDrawer(card(page, id));
    await page.getByTestId(`attach-${id}`).click();
    await expect(page.getByTestId(`attach-dialog-${id}`)).toBeVisible();
    await page
      .locator(`[data-testid="attach-dialog-${id}"] input[type="file"]`)
      .setInputFiles({ name: "spec.pdf", mimeType: "application/pdf", buffer: PDF_BYTES });
    await expect(page.getByTestId(`attach-count-${id}`)).toContainText("1 of");
    await page.waitForTimeout(500);
    await page.getByTestId(`attach-done-${id}`).click();
    await page.waitForTimeout(300);

    await page.getByTestId(`draw-${id}`).click();
    await expect(page.getByTestId("drawing-dialog")).toBeVisible();
    await page.waitForTimeout(400);
    await scribble(page);
    await page.getByTestId("drawing-add").click();
    await expect(page.getByTestId(`attach-file-${id}-1`)).toBeVisible();
    await page.waitForTimeout(800);

    await page.getByTestId(`drawer-input-${id}`).focus();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    await fit(page);
    await page.waitForTimeout(500);
  });
});

test("records guide-branch", async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  await record(browser, baseURL, "guide-branch", async (page) => {
    await open(page);

    const input = await openDrawer(card(page, rootId));
    await input.fill("Which congestion signal is most reliable?");
    await page.waitForTimeout(700);
    await page.getByTestId(`drawer-send-${rootId}`).click();
    await expect(cards(page)).toHaveCount(baseCount + 1);
    const first = cards(page).last();
    await expect(first).toHaveAttribute("data-status", "answered", { timeout: 20_000 });
    const firstId = await idOf(first);
    await page.waitForTimeout(400);
    await fit(page);

    const from = await head(page, firstId);
    await drag(page, from, 0, -200);
    await page.waitForTimeout(400);
    await fit(page);

    await page.getByTestId(`chip-${rootId}-0`).click();
    const chipInput = page.getByTestId(`drawer-input-${rootId}`);
    await expect(chipInput).toBeFocused();
    await page.waitForTimeout(600);
    await page.getByTestId(`drawer-send-${rootId}`).click();
    await expect(cards(page)).toHaveCount(baseCount + 2);
    await expect(cards(page).last()).toHaveAttribute("data-status", "answered", {
      timeout: 20_000,
    });
    await page.waitForTimeout(500);
    await fit(page);
    await page.waitForTimeout(500);
  });
});

test("records guide-select", async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  await record(browser, baseURL, "guide-select", async (page) => {
    await open(page);
    await selectPassage(page, rootId, 40);
    await openPassageAsk(page);
    await page.waitForTimeout(500);
    await page.getByTestId("ask-input").fill("Why does that matter here?");
    await page.waitForTimeout(600);
    await page.getByTestId("ask-submit").click();
    await expect(cards(page)).toHaveCount(baseCount + 1);
    await expect(cards(page).last()).toHaveAttribute("data-status", "answered", {
      timeout: 20_000,
    });
    await page.waitForTimeout(500);
    await fit(page);
    await page.waitForTimeout(500);
  });
});

test("records guide-find", async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  await record(browser, baseURL, "guide-find", async (page) => {
    await open(page);
    await pulse(page, page.getByTestId("burrow-list"));
    await page.waitForTimeout(400);

    await page.getByTestId("open-palette").click();
    const input = page.getByTestId("palette-input");
    await input.click();
    await input.pressSequentially("congestion", { delay: 130 });
    await expect(page.getByTestId("palette-row-0")).toBeVisible();
    await page.waitForTimeout(700);
    await page.getByTestId("palette-row-0").click();
    await expect(page.getByTestId("palette")).toHaveCount(0);
    await page.waitForTimeout(700);
  });
});

test("records guide-predict", async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  await record(browser, baseURL, "guide-predict", async (page) => {
    await open(page);
    const input = await openDrawer(card(page, rootId));
    await input.fill("Which signal should I trust most?");
    await page.waitForTimeout(500);
    await page.getByTestId(`drawer-prediction-${rootId}-toggle`).click();
    await page
      .getByTestId(`drawer-prediction-${rootId}`)
      .fill("I expect the sender to back off after every loss.");
    await page.waitForTimeout(700);
    await page.getByTestId(`drawer-send-${rootId}`).click();
    await expect(cards(page)).toHaveCount(baseCount + 1);
    const predicted = cards(page).last();
    await expect(predicted).toHaveAttribute("data-status", "answered", { timeout: 20_000 });
    const predictedId = await idOf(predicted);
    await page.waitForTimeout(400);

    await page.getByTestId(`prediction-toggle-${predictedId}`).click();
    await expect(page.getByTestId(`prediction-gap-${predictedId}`)).toContainText(
      "Your prediction got the main idea",
      { timeout: 20_000 },
    );
    await page.waitForTimeout(1500);
    await fit(page);
    await page.waitForTimeout(500);
  });
});