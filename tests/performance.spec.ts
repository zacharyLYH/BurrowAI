import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

// These tests pin the choices that keep the public entry light. They assert
// behavior and requests, not a machine's millisecond score; the audit numbers
// come from `scripts/measure-vitals.mjs` against a production build.
const requestedPaths = (page: import("@playwright/test").Page) => {
  const paths: string[] = [];
  page.on("request", (request) => paths.push(new URL(request.url()).pathname));
  return paths;
};

const workspaceRequest = (path: string) =>
  /workspace\.tsx|components\/canvas|components\/node-card|components\/drawing-dialog|@xyflow|mermaid|components\/markdown/.test(
    path,
  );

test("the public landing page never requests the workspace bundle", async ({ page }) => {
  const paths = requestedPaths(page);
  await page.goto("/");
  await expect(page.getByTestId("landing")).toBeVisible();
  await page.waitForTimeout(800);

  expect(paths.filter(workspaceRequest)).toEqual([]);
});

test("the sign-in page does not pull in the canvas or the editor", async ({ page }) => {
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({ status: 401, contentType: "application/json", body: "{}" }),
  );
  const paths = requestedPaths(page);
  await page.goto("/sign-in");
  await expect(page.getByTestId("auth-screen")).toBeVisible();
  await page.waitForTimeout(500);

  expect(paths.filter(workspaceRequest)).toEqual([]);
});

test("the landing does not wait for the account probe to paint", async ({ page }) => {
  let probeFinished = false;
  await page.route("**/api/auth/me", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    probeFinished = true;
    await route.fulfill({ status: 401, contentType: "application/json", body: "{}" });
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(probeFinished).toBe(false);
});

test("guide videos fetch only after they scroll near the viewport", async ({ page }) => {
  const paths = requestedPaths(page);
  await page.goto("/");
  await expect(page.getByTestId("landing")).toBeVisible();
  await page.waitForTimeout(800);

  expect(paths.filter((path) => /\/guide-.*\.webm$/.test(path))).toEqual([]);

  await page.getByTestId("guide-branch-video").scrollIntoViewIfNeeded();
  await expect
    .poll(() => paths.some((path) => path.endsWith("/guide-branch.webm")))
    .toBe(true);
});

test("phones get the smaller walkthrough poster", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByTestId("walkthrough-desktop").scrollIntoViewIfNeeded();

  const poster = readFileSync(
    new URL("../apps/web/public/walkthrough-desktop-poster-640.webp", import.meta.url),
  );
  expect(poster.byteLength).toBeLessThan(25 * 1024);
  await expect(page.getByTestId("walkthrough-desktop-video")).toHaveAttribute(
    "poster",
    "/walkthrough-desktop-poster-640.webp",
  );
});

test("the header logo is a small asset with reserved space", async ({ page }) => {
  const logo = readFileSync(new URL("../apps/web/public/logo-96.png", import.meta.url));
  expect(logo.byteLength).toBeLessThan(20 * 1024);

  await page.goto("/");
  const headerLogo = page.locator('header a[href="/"] img');
  await expect(headerLogo).toHaveAttribute("src", "/logo-96.png");
  await expect(headerLogo).toHaveAttribute("width", "36");
  await expect(headerLogo).toHaveAttribute("height", "36");
});
