import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { fixtureBurrow, fixtureNodes } from "./fixtures.ts";
import {
  baseCount,
  jump,
  open,
  openBurrows,
  rootId,
  signIn,
  viewportMatrix,
} from "./helpers.ts";
import { clearPushEvents, pushEvents, waitForPush } from "./mock-push.ts";
import { readBurrowTraces, readSpans, readTraces, resetDemoBurrow, addCard } from "./db.ts";

const device = () => `https://push.test/${Date.now()}-${Math.random().toString(16).slice(2)}`;

const hasFfmpeg = (() => {
  try {
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const subscribe = (page: Page, endpoint: string) =>
  page.request.post("/api/push/subscription", {
    data: { endpoint, p256dh: "p256dh", auth: "auth" },
  });

test.beforeEach(async ({ page }) => {
  resetDemoBurrow();
  await clearPushEvents();
  await signIn(page, { keepPushPrompt: true });
});

test("install metadata and the service worker are published", async ({ page }) => {
  const manifest = (await (await page.request.get("/manifest.webmanifest")).json()) as {
    start_url: string;
    icons: { src: string; sizes: string }[];
  };
  expect(manifest.start_url).toBe("/app");
  expect(manifest.icons).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ src: "/icon-192.png", sizes: "192x192" }),
      expect.objectContaining({ src: "/icon-512.png", sizes: "512x512" }),
    ]),
  );

  const html = await (await page.request.get("/")).text();
  expect(html).toContain('rel="manifest"');
  const worker = await (await page.request.get("/sw.js")).text();
  expect(worker).toContain('addEventListener("push"');
  expect(worker).toContain("notificationclick");
});

test("the opt-in prompt is dismissible and settings exposes this device", async ({ page }) => {
  // Chromium headless rejects the real permission prompt; mock only the API
  // the UI reads so the off state is testable.
  await page.addInitScript(() => {
    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: { permission: "default", requestPermission: async () => "granted" },
    });
  });
  await page.goto("/app");
  await expect(page.getByTestId("push-prompt")).toBeVisible();
  await page.getByTestId("push-later").click();
  await expect(page.getByTestId("push-prompt")).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId("push-prompt")).toHaveCount(0);
  await page.getByTestId("open-settings").click();
  await page.getByTestId("settings-section-notifications").click();
  await expect(page.getByTestId("push-state")).toContainText(/Off|Not supported|Blocked/);
});

test("a completion link opens its burrow and node", async ({ page }) => {
  const target = fixtureNodes[1];
  await page.goto(`/app?burrow=${fixtureBurrow.id}&node=${target.id}`);
  await expect(page.getByTestId(`card-${target.id}`)).toBeVisible();
});

test("a completion link centers its node once, not on every return", async ({ page }) => {
  await open(page);
  await page.goto(`/app?burrow=${fixtureBurrow.id}&node=node_cubic`);
  await expect(page.getByTestId("card-node_cubic")).toBeVisible();
  await openBurrows(page);
  await page.waitForTimeout(500);

  // Somewhere else on the canvas, so a second focus on the linked card shows.
  await jump(page, "TCP vs QUIC congestion", { touch: false });
  const chosenCamera = await viewportMatrix(page);

  await page.getByTestId("burrow-row-burrow_second").click();
  await expect(page.getByTestId("empty-canvas")).toBeVisible();
  await page.getByTestId("burrow-row-burrow_fixture").click();
  await expect(page.locator(".react-flow__node")).toHaveCount(baseCount);
  await page.waitForTimeout(800);

  // Returning opens the stored camera; the link no longer names a target.
  const returnedCamera = await viewportMatrix(page);
  expect(Math.abs(returnedCamera.x - chosenCamera.x)).toBeLessThan(20);
  expect(Math.abs(returnedCamera.y - chosenCamera.y)).toBeLessThan(20);
});

test("offline explains what needs a connection", async ({ page, context }) => {
  await page.goto("/app");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect(page.getByTestId("workspace")).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByTestId("offline-notice")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "You’re offline" })).toBeVisible();
  await context.setOffline(false);
});

test("a test push reaches only the subscribed device", async ({ page }) => {
  const one = device();
  const two = device();
  expect((await subscribe(page, one)).status()).toBe(201);
  expect((await subscribe(page, two)).status()).toBe(201);

  const testId = `test-${Date.now()}`;
  expect(
    (
      await page.request.post("/api/push/test", {
        data: { endpoint: one, testId },
      })
    ).status(),
  ).toBe(202);

  const push = await waitForPush((item) => item.payload.testId === testId);
  expect(push.endpoint).toBe(one);
  expect(push.payload).toMatchObject({
    title: "BurrowAI",
    body: "Notifications are working.",
  });
  expect((await pushEvents()).filter((item) => item.endpoint === two)).toHaveLength(0);
});

test("completion sends one generic push after the answer is stored", async ({ page }) => {
  const endpoint = device();
  await subscribe(page, endpoint);

  const answer = await page.request.post("/api/ask", {
    data: { parentId: rootId, origin: { question: "What is TCP?" } },
  });
  expect(answer.ok()).toBe(true);

  const push = await waitForPush((item) => item.payload.burrowId === fixtureBurrow.id);
  expect(push.payload).toMatchObject({
    title: fixtureBurrow.title,
    body: "Your card is ready.",
    burrowId: fixtureBurrow.id,
  });
  expect(push.payload.nodeId).toBeTruthy();
  expect(JSON.stringify(push.payload)).not.toContain("What is TCP?");

  // The push is a traced operation on the run, not a silent side effect.
  const notify = () =>
    readSpans(readTraces(push.payload.nodeId as string)[0]?.trace_id ?? "").find(
      (span) => span.name === "push.notify",
    );
  await expect.poll(async () => JSON.parse(notify()?.attrs_json ?? "{}").kind).toBe("completion");
});

test("a finished podcast sends one generic push", async ({ page }) => {
  test.skip(!hasFfmpeg, "ffmpeg is required for recap audio");
  const endpoint = device();
  await subscribe(page, endpoint);

  const started = await page.request.post(`/api/burrows/${fixtureBurrow.id}/recaps`);
  expect(started.status()).toBe(202);
  const recap = ((await started.json()) as { recap: { id: string } }).recap;
  await expect
    .poll(
      async () => {
        const listed = (await (
          await page.request.get(`/api/burrows/${fixtureBurrow.id}/recaps`)
        ).json()) as { recaps: { id: string; state: string }[] };
        return listed.recaps.find((item) => item.id === recap.id)?.state ?? "missing";
      },
      { timeout: 30_000 },
    )
    .toBe("ready");

  const push = await waitForPush((item) => item.payload.kind === "recap");
  expect(push.payload).toMatchObject({
    title: fixtureBurrow.title,
    body: "Your podcast is ready.",
    burrowId: fixtureBurrow.id,
    recapId: recap.id,
    kind: "recap",
  });
  expect(push.payload.nodeId).toBeUndefined();
  expect((await pushEvents()).filter((item) => item.payload.kind === "recap")).toHaveLength(1);

  // The notification is a traced child of the recap run.
  await expect
    .poll(() => {
      const trace = readBurrowTraces(fixtureBurrow.id).find((row) =>
        row.attrs_json.includes(recap.id),
      );
      const notifySpan = trace
        ? readSpans(trace.trace_id).find((span) => span.name === "push.notify")
        : undefined;
      return JSON.parse(notifySpan?.attrs_json ?? "{}").kind;
    })
    .toBe("recap");
});

test("a recap link opens the recaps sheet on that recap", async ({ page }) => {
  test.skip(!hasFfmpeg, "ffmpeg is required for recap audio");

  const startReadyRecap = async () => {
    const started = await page.request.post(`/api/burrows/${fixtureBurrow.id}/recaps`);
    expect(started.status()).toBe(202);
    const recap = ((await started.json()) as { recap: { id: string } }).recap;
    await expect
      .poll(
        async () => {
          const listed = (await (
            await page.request.get(`/api/burrows/${fixtureBurrow.id}/recaps`)
          ).json()) as { recaps: { id: string; state: string }[] };
          return listed.recaps.find((item) => item.id === recap.id)?.state ?? "missing";
        },
        { timeout: 30_000 },
      )
      .toBe("ready");
    return recap;
  };

  const first = await startReadyRecap();
  const second = await startReadyRecap();

  await page.goto(`/app?burrow=${fixtureBurrow.id}&recap=${first.id}`);
  await expect(page.getByTestId("recaps")).toBeVisible();
  // The linked recap is selected even though a newer one is in the list.
  await expect(page.getByTestId("recap-player")).toHaveAttribute(
    "src",
    new RegExp(`${first.id}/audio$`),
  );
  await expect(page.getByTestId(`recap-row-${second.id}`)).toBeVisible();
});

test("a failed podcast sends one generic push and stays retryable", async ({ page }) => {
  const endpoint = device();
  await subscribe(page, endpoint);
  addCard("zzrecapblock");

  const started = await page.request.post(`/api/burrows/${fixtureBurrow.id}/recaps`);
  expect(started.status()).toBe(202);
  const recap = ((await started.json()) as { recap: { id: string } }).recap;
  await expect
    .poll(
      async () => {
        const listed = (await (
          await page.request.get(`/api/burrows/${fixtureBurrow.id}/recaps`)
        ).json()) as { recaps: { id: string; state: string }[] };
        return listed.recaps.find((item) => item.id === recap.id)?.state ?? "missing";
      },
      { timeout: 30_000 },
    )
    .toBe("failed");

  const push = await waitForPush((item) => item.payload.kind === "recap-failure");
  expect(push.payload).toMatchObject({
    title: fixtureBurrow.title,
    body: "Your podcast failed. Open BurrowAI to retry.",
    burrowId: fixtureBurrow.id,
    recapId: recap.id,
    kind: "recap-failure",
  });
  expect(push.payload.nodeId).toBeUndefined();
  expect(JSON.stringify(push.payload)).not.toContain("Recap failed review");
  expect(
    (await pushEvents()).filter((item) => item.payload.kind === "recap-failure"),
  ).toHaveLength(1);

  // The failure push belongs to the recap run, just like the success push.
  await expect
    .poll(() => {
      const trace = readBurrowTraces(fixtureBurrow.id).find(
        (row) => row.status === "error" && row.attrs_json.includes(recap.id),
      );
      const notifySpan = trace
        ? readSpans(trace.trace_id).find((span) => span.name === "push.notify")
        : undefined;
      return JSON.parse(notifySpan?.attrs_json ?? "{}").kind;
    })
    .toBe("recap-failure");
});

test("a cancelled recap sends no push", async ({ page }) => {
  const endpoint = device();
  await subscribe(page, endpoint);
  addCard("zzrecapslow");

  const started = await page.request.post(`/api/burrows/${fixtureBurrow.id}/recaps`);
  expect(started.status()).toBe(202);
  const recap = ((await started.json()) as { recap: { id: string } }).recap;
  // Deleting is the user cancelling the background job.
  expect(
    (await page.request.delete(`/api/burrows/${fixtureBurrow.id}/recaps/${recap.id}`)).status(),
  ).toBe(204);

  // Wait past the slow writer reply so a late completion cannot hide a push.
  await page.waitForTimeout(6500);
  expect((await pushEvents()).filter((item) => item.payload.recapId === recap.id)).toHaveLength(0);
});

test("failure sends one generic push after the card is stored", async ({ page }) => {
  const endpoint = device();
  await subscribe(page, endpoint);

  const answer = await page.request.post("/api/ask", {
    data: { parentId: rootId, origin: { question: "Does zzfail notify?" } },
  });
  expect(answer.ok()).toBe(true);

  const push = await waitForPush((item) => item.payload.kind === "failure");
  expect(push.payload).toMatchObject({
    title: fixtureBurrow.title,
    body: "Couldn't finish this card. Open BurrowAI to retry.",
    burrowId: fixtureBurrow.id,
    kind: "failure",
  });
  expect(push.payload.nodeId).toBeTruthy();
  expect(JSON.stringify(push.payload)).not.toContain("zzfail");
});

test("unsubscribing removes the device", async ({ page }) => {
  const endpoint = device();
  await subscribe(page, endpoint);

  expect(
    (await page.request.delete("/api/push/subscription", { data: { endpoint } })).status(),
  ).toBe(204);
  expect(
    (await (await page.request.get(`/api/push/status?endpoint=${encodeURIComponent(endpoint)}`)).json()) as {
      subscribed: boolean;
    },
  ).toEqual({ subscribed: false });
  expect(
    (
      await page.request.post("/api/push/test", {
        data: { endpoint },
      })
    ).status(),
  ).toBe(404);
});

test("the push prompt lives outside the workspace and never moves the toolbar", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: { permission: "default", requestPermission: async () => "granted" },
    });
  });
  await page.goto("/app");
  await expect(page.getByTestId("push-prompt")).toBeVisible();
  expect(
    await page.getByTestId("push-prompt").evaluate((element) => element.parentElement === document.body),
  ).toBe(true);

  const withPrompt = await page.getByTestId("toolbar").boundingBox();
  await page.getByTestId("push-later").click();
  await expect(page.getByTestId("push-prompt")).toHaveCount(0);
  const withoutPrompt = await page.getByTestId("toolbar").boundingBox();
  expect(withPrompt).toEqual(withoutPrompt);
});
