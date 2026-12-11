import { expect, test } from "@playwright/test";
import { resetDemoBurrow } from "./db.ts";
import { signIn } from "./helpers.ts";

test("signed-out visitors see the public landing page and its sign-in links", async ({ page }) => {
  await page.goto("/");

  await expect(page.getByTestId("landing")).toBeVisible();
  await expect(page.getByTestId("auth-screen")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Deep research with AI the smarter way",
  );
  await expect(page.getByTestId("install-ios")).toContainText("Add to Home Screen");
  await expect(page.getByTestId("install-android")).toContainText("Install app");

  await expect(page.getByTestId("guide")).toBeVisible();
  await expect(page.getByTestId("guide-model")).toBeVisible();
  await expect(page.getByTestId("guide-recap")).toBeVisible();
  await expect(page.getByTestId("guide-step-1")).toContainText("Providers");
  await expect(page.getByTestId("guide-step-1")).toContainText("API key");
  const marquee = page.getByTestId("feature-marquee");
  await expect(marquee).toBeVisible();
  await expect(marquee.locator("> div").first()).toHaveCSS("animation-name", "marquee");

  for (const [video, source] of [
    [page.getByTestId("guide-ask-video"), "/guide-ask.webm"],
    [page.getByTestId("guide-branch-video"), "/guide-branch.webm"],
    [page.getByTestId("guide-select-video"), "/guide-select.webm"],
    [page.getByTestId("guide-find-video"), "/guide-find.webm"],
    [page.getByTestId("guide-predict-video"), "/guide-predict.webm"],
  ] as const) {
    await expect(video).toBeVisible();
    // Media below the fold mounts its source only when it is near the viewport.
    await video.scrollIntoViewIfNeeded();
    expect(
      await video.evaluate(
        (element: HTMLVideoElement) => element.autoplay && element.loop && element.muted,
      ),
    ).toBe(true);
    await expect(video.locator("source")).toHaveAttribute("src", source);
  }

  const desktop = page.getByTestId("walkthrough-desktop-video");
  const mobile = page.getByTestId("walkthrough-mobile-video");
  await expect(desktop).toBeVisible();
  await expect(mobile).toBeVisible();

  for (const [video, source, captions] of [
    [desktop, "/walkthrough-desktop.webm", "/walkthrough-desktop.vtt"],
    [mobile, "/walkthrough-mobile.webm", "/walkthrough-mobile.vtt"],
  ] as const) {
    await expect(video).toHaveAttribute("controls", "");
    expect(
      await video.evaluate(
        (element: HTMLVideoElement) => element.autoplay && element.loop && element.muted,
      ),
    ).toBe(true);
    await expect(video.locator("source")).toHaveAttribute("src", source);
    await expect(video.locator("track")).toHaveAttribute("src", captions);
    await expect(video.locator("track")).toHaveAttribute("kind", "captions");
  }

  await expect(page.getByTestId("landing-signup")).toHaveAttribute("href", "/sign-in");
  await expect(page.getByTestId("landing-signin")).toHaveAttribute("href", "/sign-in");
  await page.getByTestId("landing-signin").click();
  await expect(page.getByTestId("auth-screen")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/sign-in");
});

test("videos open in a wide lightbox", async ({ page }) => {
  await page.goto("/");

  await page.getByTestId("guide-ask-video-expand").click();
  const lightbox = page.getByTestId("video-lightbox");
  await expect(lightbox).toBeVisible();
  await expect(lightbox.locator("source")).toHaveAttribute("src", "/guide-ask.webm");
  expect(
    await lightbox.evaluate(
      (element: HTMLVideoElement) => element.autoplay && element.loop && element.muted,
    ),
  ).toBe(true);
  await page.getByTestId("video-lightbox-close").click();
  await expect(lightbox).toHaveCount(0);

  await page.getByTestId("walkthrough-desktop-expand").click();
  await expect(lightbox).toBeVisible();
  await expect(lightbox.locator("source")).toHaveAttribute("src", "/walkthrough-desktop.webm");
  await expect(lightbox.locator("track")).toHaveAttribute("src", "/walkthrough-desktop.vtt");
});

test("sign-in and workspace link back to the landing page", async ({ page }) => {
  resetDemoBurrow();
  await page.goto("/sign-in");
  await expect(page.getByTestId("auth-home")).toHaveAttribute("href", "/");
  await page.getByTestId("auth-home").click();
  await expect(page.getByTestId("landing")).toBeVisible();

  await signIn(page);
  await page.goto("/app");
  // Home moved to the sidebar header, next to the logo.
  await expect(page.getByTestId("burrow-sidebar").getByTestId("open-home")).toHaveAttribute(
    "href",
    "/",
  );
  await expect(page.getByTestId("toolbar").getByTestId("open-home")).toHaveCount(0);
});

test("landing fits a phone without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  await expect(page.getByTestId("walkthrough-desktop")).toBeVisible();
  await expect(page.getByTestId("walkthrough-mobile")).toBeVisible();
  await expect(page.getByTestId("install-ios")).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});

test("the desktop walkthrough shows the full recording at a readable size", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");

  const video = page.getByTestId("walkthrough-desktop-video");
  await expect(video).toBeVisible();
  const box = await video.boundingBox();
  if (!box) throw new Error("no desktop video");
  // The Safari screen is 1200/1203 of the frame, so this is the rendered video.
  expect(box.width).toBeGreaterThan(780);
  // 16:9 inside the 12:7 Safari screen: contain keeps both x-axis ends visible.
  expect(await video.evaluate((element) => getComputedStyle(element).objectFit)).toBe("contain");
});

test("signed-in visitors stay on the landing page and can open the workspace", async ({ page }) => {
  await signIn(page);
  await page.goto("/");

  await expect(page.getByTestId("landing")).toBeVisible();
  await expect(page.getByTestId("app")).toHaveCount(0);
  await expect(page.getByTestId("open-workspace")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/");

  const cta = page.getByTestId("landing-open");
  const gradient = cta.locator(".animate-gradient");
  await expect(gradient).toHaveText("Go to your burrows");
  expect(await gradient.evaluate((element) => getComputedStyle(element).animationName)).toBe(
    "gradient",
  );
  expect(await gradient.evaluate((element) => getComputedStyle(element).backgroundImage)).toContain(
    "linear-gradient",
  );
});

test("sign-in sends a signed-in visitor to the workspace", async ({ page }) => {
  await signIn(page);
  await page.goto("/sign-in");

  await expect(page.getByTestId("workspace")).toBeVisible();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/app");
});

test("metadata, sitemap, robots and production assets are published", async ({ page }) => {
  await page.goto("/");

  await expect(page).toHaveTitle(/BurrowAI/);
  const content = (selector: string) => page.locator(selector).getAttribute("content");
  expect(await content('meta[name="description"]')).toContain("branch");
  expect(await content('meta[name="robots"]')).toBe("index,follow");
  expect(await content('meta[property="og:title"]')).toContain("BurrowAI");
  expect(await content('meta[property="og:image"]')).toBe(
    "https://burrowai.dev/walkthrough-desktop-poster.png",
  );
  expect(await content('meta[name="twitter:card"]')).toBe("summary_large_image");
  expect(await page.locator('link[rel="canonical"]').getAttribute("href")).toBe(
    "https://burrowai.dev/",
  );

  const robots = await page.request.get("/robots.txt");
  expect(robots.ok()).toBe(true);
  expect(await robots.text()).toContain("Sitemap: https://burrowai.dev/sitemap.xml");

  const sitemap = await page.request.get("/sitemap.xml");
  expect(sitemap.ok()).toBe(true);
  expect(await sitemap.text()).toContain("<loc>https://burrowai.dev/</loc>");

  for (const asset of [
    "/guide-model.png",
    "/guide-recap.png",
    "/guide-ask.webm",
    "/guide-ask-poster.png",
    "/guide-branch.webm",
    "/guide-branch-poster.png",
    "/guide-select.webm",
    "/guide-select-poster.png",
    "/guide-find.webm",
    "/guide-find-poster.png",
    "/guide-predict.webm",
    "/guide-predict-poster.png",
    "/walkthrough-desktop.webm",
    "/walkthrough-desktop.vtt",
    "/walkthrough-desktop-poster.png",
    "/walkthrough-mobile.webm",
    "/walkthrough-mobile.vtt",
    "/walkthrough-mobile-poster.png",
    "/favicon.png",
  ]) {
    expect((await page.request.get(asset)).ok(), asset).toBe(true);
  }
});

test("the walkthrough frames wear Safari and iPhone chrome", async ({ page }) => {
  await page.goto("/");

  const desktop = page.getByTestId("walkthrough-desktop");
  const desktopVideo = page.getByTestId("walkthrough-desktop-video");
  const phone = page.getByTestId("walkthrough-mobile");
  const phoneVideo = page.getByTestId("walkthrough-mobile-video");

  await expect(desktop).toBeVisible();
  await expect(phone).toBeVisible();
  await expect(desktopVideo).toBeVisible();
  await expect(phoneVideo).toBeVisible();
  await expect(desktop.locator('svg[viewBox="0 0 1203 753"]')).toHaveCount(1);
  await expect(phone.locator('svg[viewBox="0 0 433 882"]')).toHaveCount(1);

  const phoneBox = await phone.boundingBox();
  const videoBox = await phoneVideo.boundingBox();
  if (!phoneBox || !videoBox) throw new Error("missing frame");
  expect(videoBox.x).toBeGreaterThanOrEqual(phoneBox.x - 1);
  expect(videoBox.y).toBeGreaterThanOrEqual(phoneBox.y - 1);
  expect(videoBox.width).toBeLessThanOrEqual(phoneBox.width + 1);
});
