import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator } from "@playwright/test";
import { resetDemoBurrow } from "./db.ts";
import { card, cards, drag, head, openDrawer, selectPassage, signIn } from "./helpers.ts";

test.skip(process.env.WALKTHROUGH !== "1", "run npm run walkthrough");

const PUBLIC_DIR = fileURLToPath(new URL("../apps/web/public/", import.meta.url));

const QUESTION = "How does TCP congestion control work?";
const PREDICTION = "I expect the window to grow because each ACK adds a segment.";
const DRAWER_ASK = "Which congestion signal is most reliable?";
const CHILD_ASK = "What breaks that assumption?";
const PASSAGE_ASK = "Why does that matter here?";
const PREDICT_ASK = "Which signal should I trust most?";
const SEARCH = "congestion";

const PROFILES = [
  {
    name: "desktop",
    viewport: { width: 1280, height: 720 },
    isMobile: false,
    hasTouch: false,
  },
  {
    name: "mobile",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
] as const;

const idOf = async (locator: Locator) => {
  const testId = await locator.getAttribute("data-testid");
  if (!testId?.startsWith("card-")) throw new Error("not a card");
  return testId.slice("card-".length);
};

const stamp = (ms: number) => {
  const value = Math.max(0, Math.round(ms));
  const hours = String(Math.floor(value / 3_600_000)).padStart(2, "0");
  const minutes = String(Math.floor(value / 60_000) % 60).padStart(2, "0");
  const seconds = String(Math.floor(value / 1000) % 60).padStart(2, "0");
  return `${hours}:${minutes}:${seconds}.${String(value % 1000).padStart(3, "0")}`;
};

for (const profile of PROFILES) {
  test(`records the ${profile.name} walkthrough`, async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    resetDemoBurrow();

    const context = await browser.newContext({
      baseURL,
      viewport: profile.viewport,
      isMobile: profile.isMobile,
      hasTouch: profile.hasTouch,
      recordVideo: {
        dir: `test-results/walkthrough-${profile.name}`,
        size: profile.viewport,
      },
    });
    const page = await context.newPage();

    const started = Date.now();
    const cues: { at: number; text: string }[] = [];
    const cue = (text: string) => cues.push({ at: Date.now() - started, text });
    const pause = (ms = 500) => page.waitForTimeout(ms);

    await signIn(page);
    // Open the empty fixture burrow so the recording starts on a blank canvas.
    await page.goto("/app?burrow=burrow_second");
    await expect(page.getByTestId("workspace")).toBeVisible();
    await expect(page.getByTestId("empty-canvas")).toBeVisible();
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "light";
    });
    await page.addStyleTag({
      content: `
        [data-walkthrough-pulse]{outline:3px solid #10b981;outline-offset:3px;border-radius:8px}
        .db-walkthrough-ripple{position:fixed;z-index:9999;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:9999px;background:rgb(16 185 129 / .35);border:1px solid rgb(16 185 129 / .6);pointer-events:none;animation:db-walkthrough-ripple 520ms ease-out forwards}
        @keyframes db-walkthrough-ripple{from{transform:scale(.4);opacity:1}to{transform:scale(2.4);opacity:0}}
      `,
    });

    const pulse = async (target: Locator) => {
      await target.evaluate((element) => element.setAttribute("data-walkthrough-pulse", ""));
      await pause(350);
      await target.evaluate((element) => element.removeAttribute("data-walkthrough-pulse"));
    };
    const rippleAt = async (x: number, y: number) => {
      await page.evaluate(
        ({ x, y }) => {
          const dot = document.createElement("div");
          dot.className = "db-walkthrough-ripple";
          dot.style.left = `${x}px`;
          dot.style.top = `${y}px`;
          document.body.appendChild(dot);
          window.setTimeout(() => dot.remove(), 600);
        },
        { x, y },
      );
      await pause(120);
    };
    const click = async (target: Locator) => {
      const box = await target.boundingBox();
      if (box) await rippleAt(box.x + box.width / 2, box.y + box.height / 2);
      await target.click();
    };
    const fitted = async () => {
      await click(page.getByRole("button", { name: "Fit" }));
      await pause(500);
    };
    const nudge = async (id: string, dy: number) => {
      const from = await head(page, id);
      await rippleAt(from.x, from.y);
      await drag(page, from, 0, dy);
      await pause(500);
    };
    const answered = (target: Locator) =>
      expect(target).toHaveAttribute("data-status", "answered", { timeout: 20_000 });
    const openSidebar = async () => {
      if (!profile.isMobile) return;
      await click(page.getByTestId("open-burrows"));
      await expect(page.getByRole("dialog", { name: "Burrows" })).toBeVisible();
    };
    const closeSidebar = async () => {
      if (!profile.isMobile) return;
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog", { name: "Burrows" })).toHaveCount(0);
    };

    cue("Start from a blank canvas");
    await pause(900);

    cue("Ask a question to start a burrow");
    await click(page.getByTestId("empty-new-burrow"));
    await expect(page.getByTestId("new-burrow-dialog")).toBeVisible();
    await page.getByTestId("new-burrow-input").fill(QUESTION);
    await pause(800);
    await click(page.getByTestId("new-burrow-submit"));

    cue("The answer streams into the root card");
    await expect(cards(page)).toHaveCount(1);
    const root = cards(page).last();
    await expect(root).toHaveAttribute("data-status", "pending");
    await answered(root);
    const rootId = await idOf(root);
    await pause(700);
    await fitted();

    cue("Branch in any direction");
    const firstInput = await openDrawer(card(page, rootId));
    await firstInput.fill(DRAWER_ASK);
    await pause(900);
    await firstInput.press("Enter");
    await expect(cards(page)).toHaveCount(2);
    const first = cards(page).last();
    await answered(first);
    const firstId = await idOf(first);
    await pause(500);

    cue("Drag cards to arrange the tree");
    await nudge(firstId, -280);
    await fitted();

    cue("Chips suggest the next follow-up");
    await click(page.getByTestId(`chip-${rootId}-0`));
    const chipInput = page.getByTestId(`drawer-input-${rootId}`);
    await expect(chipInput).toBeFocused();
    await pause(900);
    await chipInput.press("Enter");
    await expect(cards(page)).toHaveCount(3);
    const chip = cards(page).last();
    await answered(chip);
    const chipId = await idOf(chip);
    await pause(400);
    await nudge(chipId, 280);
    await fitted();

    cue("Follow up from a child card");
    const childInput = await openDrawer(card(page, firstId));
    await childInput.fill(CHILD_ASK);
    await pause(900);
    await childInput.press("Enter");
    await expect(cards(page)).toHaveCount(4);
    await answered(cards(page).last());
    await pause(500);
    await fitted();

    cue("Select any passage to ask about it");
    await selectPassage(page, rootId, 36);
    await expect(page.getByTestId("ask-popover")).toBeVisible();
    await pause(700);
    await page.getByTestId("ask-input").fill(PASSAGE_ASK);
    await pause(900);
    await click(page.getByTestId("ask-submit"));
    await expect(cards(page)).toHaveCount(5);
    await answered(cards(page).last());
    await pause(500);

    cue("One root, many branches");
    await fitted();
    await pause(900);

    cue("Every burrow stays in the sidebar");
    await openSidebar();
    await pulse(page.getByTestId("burrow-list"));
    await pause(1400);
    await closeSidebar();
    await pause(300);

    cue("⌘K searches every card by a word");
    await click(page.getByTestId("open-palette"));
    await page.getByTestId("palette-input").fill(SEARCH);
    await expect(page.getByTestId("palette-row-0")).toBeVisible();
    await pause(1100);
    await click(page.getByTestId("palette-row-0"));
    await expect(page.getByTestId("palette")).toHaveCount(0);
    await pause(800);

    cue("Optional: predict before you read");
    const predictionInput = await openDrawer(card(page, rootId));
    await predictionInput.fill(PREDICT_ASK);
    await pause(700);
    await click(page.getByTestId(`drawer-prediction-${rootId}-toggle`));
    await page.getByTestId(`drawer-prediction-${rootId}`).fill(PREDICTION);
    await pause(1000);
    await predictionInput.press("Enter");
    await expect(cards(page)).toHaveCount(6);
    const predicted = cards(page).last();
    await answered(predicted);
    const predictedId = await idOf(predicted);
    await pause(500);

    cue("Your prediction is compared with the answer");
    await click(page.getByTestId(`prediction-toggle-${predictedId}`));
    await expect(page.getByTestId(`prediction-gap-${predictedId}`)).toContainText(
      "Your prediction got the main idea",
      { timeout: 20_000 },
    );
    await pause(2000);

    const stem = `walkthrough-${profile.name}`;
    await page.screenshot({ path: `${PUBLIC_DIR}${stem}-poster.png` });
    const ended = Date.now() - started;
    await page.close();
    await page.video()?.saveAs(`${PUBLIC_DIR}${stem}.webm`);
    await context.close();

    const captions = [
      "WEBVTT",
      "",
      ...cues.map((entry, index) => {
        const until = cues[index + 1]?.at ?? ended + 500;
        return `${stamp(entry.at)} --> ${stamp(until)}\n${entry.text}\n`;
      }),
    ].join("\n");
    writeFileSync(`${PUBLIC_DIR}${stem}.vtt`, captions);
  });
}
