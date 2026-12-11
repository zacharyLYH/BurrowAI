import { expect, test } from "@playwright/test";
import { fixtureBurrow, fixtureBurrows } from "./fixtures.ts";
import type { Burrow } from "@burrowai/types";
import { resetDemoBurrow } from "./db.ts";
import { cards, open, openBurrows, signIn } from "./helpers.ts";
import { latestCode } from "./mock-smtp.ts";

test.beforeEach(() => resetDemoBurrow());

const list = (page: import("@playwright/test").Page) => page.getByTestId("burrow-list");
const row = (page: import("@playwright/test").Page, title: string) =>
  list(page).getByRole("button", { name: title, exact: true });

const startBurrow = async (page: import("@playwright/test").Page, question: string) => {
  await page.getByTestId("new-burrow").click();
  await expect(page.getByTestId("new-burrow-dialog")).toBeVisible();
  await page.getByTestId("new-burrow-input").fill(question);
  await page.getByTestId("new-burrow-submit").click();
};

test("desktop starts with the sidebar closed and the header can collapse it", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/app");
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  const sidebar = page.getByTestId("burrow-sidebar");
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");

  await page.getByTestId("open-burrows").click();
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await page.waitForTimeout(250);
  await page.getByTestId("sidebar-collapse").click();
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
});

test("lists, starts a burrow, switches and remembers the selected burrow", async ({ page }) => {
  await open(page);
  await expect(list(page).locator('[data-testid^="burrow-row-"]')).toHaveCount(fixtureBurrows.length);
  await expect(row(page, fixtureBurrow.title)).toHaveAttribute("aria-current", "page");

  // A new burrow opens on its first question, already sending.
  await startBurrow(page, "  What is a signal?  ");
  await expect(page.getByTestId("new-burrow-dialog")).toHaveCount(0);
  await expect(row(page, "What is a signal?")).toHaveAttribute("aria-current", "page");
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first()).toHaveAttribute("data-status", "answered", { timeout: 15000 });

  // Duplicate titles are rejected case-insensitively, never silently renamed.
  await startBurrow(page, "what is a signal?");
  await expect(page.getByTestId("new-burrow-error")).toContainText(
    "A burrow with that title already exists",
  );
  await expect(page.getByTestId("new-burrow-dialog")).toBeVisible();
  await expect(list(page).locator('[data-testid^="burrow-row-"]')).toHaveCount(
    fixtureBurrows.length + 1,
  );
  await page.keyboard.press("Escape");

  // Switching loads that burrow's cards; the selection survives a reload.
  await row(page, fixtureBurrow.title).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  await expect(page.getByTestId("burrow-title")).toHaveText(fixtureBurrow.title);
  await openBurrows(page);

  await row(page, "What is a signal?").click();
  await expect(cards(page)).toHaveCount(1);
  await page.reload();
  await expect(cards(page)).toHaveCount(1);
  await expect(row(page, "What is a signal?")).toHaveAttribute("aria-current", "page");

  await page.goto("/app?burrow=burrow_second");
  await expect(page.getByTestId("empty-canvas")).toBeVisible();
  await openBurrows(page);
  await row(page, fixtureBurrow.title).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  await page.reload();
  await expect(page.getByTestId("burrow-title")).toHaveText(fixtureBurrow.title);
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  expect(new URL(page.url()).searchParams.get("burrow")).toBeNull();
});

test("a first ask that fails keeps the current burrow and says so", async ({ page }) => {
  await open(page);
  await page.route("**/api/ask", (route) => route.fulfill({ status: 500, body: "boom" }));
  await startBurrow(page, "Will this start?");

  await expect(
    page.getByText(
      "The burrow was created, but its first card could not start: Request failed (HTTP 500).",
    ),
  ).toBeVisible();
  await expect(page.getByTestId("burrow-title")).toHaveText(fixtureBurrow.title);
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
});

test("a new burrow that cannot reach the server says so and unlocks the form", async ({
  page,
}) => {
  await open(page);
  await page.route("**/api/burrows", (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue(),
  );
  await startBurrow(page, "Does this start?");

  await expect(page.getByTestId("new-burrow-error")).toContainText("Could not reach the server");
  await expect(page.getByTestId("new-burrow-submit")).toBeEnabled();
});

test("Return adds a newline in the new burrow input; Start submits", async ({ page }) => {
  await open(page);
  await page.getByTestId("new-burrow").click();

  const input = page.getByTestId("new-burrow-input");
  await input.fill("First line");
  await input.press("Enter");
  await input.type("Second line");
  await expect(input).toHaveValue("First line\nSecond line");
  await expect(page.getByTestId("new-burrow-dialog")).toBeVisible();

  await page.getByTestId("new-burrow-submit").click();
  await expect(page.getByTestId("new-burrow-dialog")).toHaveCount(0, { timeout: 10000 });
});

test("double-clicking Start creates one burrow", async ({ page }) => {
  await open(page);
  let creates = 0;
  await page.route("**/api/burrows", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    creates += 1;
    // Keep the dialog open long enough for the second click to hit submit again.
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.continue();
  });

  await page.getByTestId("new-burrow").click();
  await page.getByTestId("new-burrow-input").fill("Ask only once");
  await page.getByTestId("new-burrow-submit").dblclick();

  await expect(page.getByTestId("new-burrow-dialog")).toHaveCount(0, { timeout: 10000 });
  expect(creates).toBe(1);
});

test("reopening the new burrow dialog starts without the last error", async ({ page }) => {
  await open(page);
  await startBurrow(page, fixtureBurrow.title);
  await expect(page.getByTestId("new-burrow-error")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("new-burrow-dialog")).toHaveCount(0);
  await page.getByTestId("new-burrow").click();

  await expect(page.getByTestId("new-burrow-dialog")).toBeVisible();
  await expect(page.getByTestId("new-burrow-error")).toHaveCount(0);
});

test("a new burrow wears its root's generated title", async ({ page }) => {
  await open(page);
  await startBurrow(page, "zztitle: how do congestion signals work?");
  await expect(cards(page).first()).toHaveAttribute("data-status", "answered", { timeout: 15000 });

  // The title streams in with the root's meta and names the sidebar row and header.
  await expect(row(page, "Congestion signals")).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("burrow-title")).toHaveText("Congestion signals");
  // It is stored, not just rendered locally.
  await page.reload();
  await openBurrows(page);
  await expect(row(page, "Congestion signals")).toBeVisible();
});

test("a manual burrow rename is not overwritten by the root's title", async ({ page }) => {
  await open(page);
  const created = await page.request.post("/api/burrows", { data: { title: "My own name" } });
  expect(created.status()).toBe(201);
  const { burrow: namedBurrow } = (await created.json()) as { burrow: { id: string } };

  // The root's generated title arrives after the name was already chosen.
  const ask = await page.request.post("/api/ask", {
    data: {
      parentId: null,
      burrowId: namedBurrow.id,
      origin: { question: "zztitle: how do congestion signals work?" },
    },
  });
  expect(await ask.text()).toContain('"type":"node.done"');

  const stored = (await (
    await page.request.get(`/api/burrows/${namedBurrow.id}`)
  ).json()) as { burrow: { title: string } };
  expect(stored.burrow.title).toBe("My own name");
});

test("a generated title that collides leaves the burrow name alone", async ({ page }) => {
  await open(page);
  // Another burrow already owns the generated title.
  await page.request.patch("/api/burrows/burrow_fixture", {
    data: { title: "Congestion signals" },
  });
  await page.reload();
  await openBurrows(page);

  await startBurrow(page, "zztitle: how do congestion signals work?");
  await expect(cards(page).first()).toHaveAttribute("data-status", "answered", { timeout: 15000 });
  // The rename was rejected, so neither the sidebar nor the row invents a name.
  await expect(row(page, "zztitle: how do congestion signals work?")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.reload();
  await openBurrows(page);
  await expect(row(page, "zztitle: how do congestion signals work?")).toBeVisible();
});

test("the first message is a root card in the new burrow", async ({ page }) => {
  await open(page);
  await startBurrow(page, "What is a signal?");
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first()).toHaveAttribute("data-status", "answered", { timeout: 15000 });

  const selected = await list(page)
    .locator('[aria-current="page"]')
    .getAttribute("data-testid");
  const id = selected!.replace("burrow-row-", "");
  const view = (await (await page.request.get(`/api/burrows/${id}`)).json()) as {
    nodes: { parentId: string | null; origin: { question: string } }[];
  };
  expect(view.nodes).toHaveLength(1);
  expect(view.nodes[0].parentId).toBeNull();
  expect(view.nodes[0].origin.question).toBe("What is a signal?");
});

test("renames a burrow and rejects a case-only duplicate", async ({ page }) => {
  await open(page);
  const id = "burrow_second";

  await page.getByTestId(`burrow-menu-${id}`).click();
  await page.getByTestId(`burrow-rename-${id}`).click();
  const input = page.getByTestId(`rename-burrow-${id}`);
  await input.fill("QUIC deep dive");
  await input.press("Enter");
  await expect(row(page, "QUIC deep dive")).toBeVisible();

  // Case-only duplicates conflict against another burrow of the same user.
  await page.getByTestId(`burrow-menu-${id}`).click();
  await page.getByTestId(`burrow-rename-${id}`).click();
  await page.getByTestId(`rename-burrow-${id}`).fill("tcp CONGESTION control");
  await page.getByTestId(`rename-burrow-${id}`).press("Enter");
  await expect(page.getByText("A burrow with that title already exists")).toBeVisible();
  await expect(page.getByTestId(`rename-burrow-${id}`)).toHaveValue("tcp CONGESTION control");
  await page.getByTestId(`rename-burrow-${id}`).press("Escape");
  await expect(row(page, "QUIC deep dive")).toBeVisible();

  const saved = (await (await page.request.get("/api/burrows")).json()) as { burrows: Burrow[] };
  expect(saved.burrows.find((burrow) => burrow.id === id)?.title).toBe("QUIC deep dive");
});

test("deletes a burrow with its cards and hands the canvas to the next one", async ({ page }) => {
  await open(page);
  const id = fixtureBurrow.id;
  const menu = async () => {
    await page.getByTestId(`burrow-menu-${id}`).click();
    await page.getByTestId(`burrow-delete-${id}`).click();
  };

  // Deleting every card deserves a question first.
  await menu();
  await expect(page.getByTestId("delete-burrow-dialog")).toBeVisible();
  await page.getByTestId("delete-burrow-cancel").click();
  await expect(page.getByTestId("delete-burrow-dialog")).toHaveCount(0);
  await expect(row(page, fixtureBurrow.title)).toBeVisible();

  await menu();
  await page.getByTestId("delete-burrow-confirm").click();
  await expect(page.getByTestId("delete-burrow-dialog")).toHaveCount(0);
  await expect(row(page, fixtureBurrow.title)).toHaveCount(0);
  await expect(list(page).locator('[data-testid^="burrow-row-"]')).toHaveCount(
    fixtureBurrows.length - 1,
  );

  // The next burrow takes the canvas, and the burrow is gone for good.
  await expect(page.getByTestId("burrow-title")).toHaveText("QUIC transport");
  expect((await page.request.get(`/api/burrows/${id}`)).status()).toBe(404);
  expect((await page.request.delete(`/api/burrows/${id}`)).status()).toBe(404);
});

test("deleting the last burrow leaves a fresh one, never a dead end", async ({ page }) => {
  await open(page);
  // Clear the others through the API; the menu drives the last delete.
  for (const burrow of fixtureBurrows.slice(1)) {
    expect((await page.request.delete(`/api/burrows/${burrow.id}`)).status()).toBe(204);
  }
  await page.reload();
  await openBurrows(page);
  await expect(list(page).locator('[data-testid^="burrow-row-"]')).toHaveCount(1);

  await page.getByTestId(`burrow-menu-${fixtureBurrow.id}`).click();
  await page.getByTestId(`burrow-delete-${fixtureBurrow.id}`).click();
  await page.getByTestId("delete-burrow-confirm").click();

  await expect(row(page, "New burrow")).toBeVisible();
  await expect(list(page).locator('[data-testid^="burrow-row-"]')).toHaveCount(1);
});

test("a failed account check offers retry instead of signing out", async ({ page }) => {
  await signIn(page);
  let checkIsFailing = true;
  await page.route("**/api/auth/me", (route) =>
    checkIsFailing
      ? route.fulfill({ status: 500, body: "boom" })
      : route.continue(),
  );

  await page.goto("/app");
  await expect(page.getByText("Couldn't check your account.")).toBeVisible();
  await expect(page.getByTestId("auth-screen")).toHaveCount(0);

  checkIsFailing = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
});

test("another user's burrows never appear in the list", async ({ page }) => {
  const email = `other-${Date.now()}@example.test`;
  expect((await page.request.post("/api/auth/email", { data: { email } })).status()).toBe(202);
  const code = await latestCode(email);
  expect((await page.request.post("/api/auth/verify", { data: { email, code } })).status()).toBe(200);
  // Another user may reuse a title that the demo account already owns.
  const shared = await page.request.post("/api/burrows", { data: { title: fixtureBurrow.title } });
  expect(shared.status()).toBe(201);
  const created = await page.request.post("/api/burrows", {
    data: { title: "Someone else's burrow" },
  });
  expect(created.status()).toBe(201);

  await open(page);
  await expect(list(page).locator('[data-testid^="burrow-row-"]')).toHaveCount(fixtureBurrows.length);
  await expect(page.getByText("Someone else's burrow")).toHaveCount(0);
});
