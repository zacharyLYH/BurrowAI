import { expect, test } from "@playwright/test";
import { fixtureBurrow } from "./fixtures.ts";
import { testApp, type TestApp } from "./app-harness.ts";

// The API is the trust boundary: every route rejects a malformed payload with a
// 400 before it reaches the database. These exercise that edge directly.
let api: TestApp;

test.beforeAll(async () => {
  api = await testApp("burrowai-validation-");
});

const call = (path: string, method = "GET", body?: unknown) =>
  api.call(path, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });

test("ask rejects every malformed payload", async () => {
  const cases: unknown[] = [
    {},
    { nodeId: 1, origin: { question: "x" } },
    { parentId: 1, origin: { question: "x" } },
    { burrowId: 1, origin: { question: "x" } },
    { parentId: null, origin: { question: "x" } },
    { origin: "nope" },
    { origin: { question: "" } },
    { parentId: "node_root", origin: { question: "x" }, prediction: 1 },
  ];
  for (const body of cases) {
    expect((await call("/ask", "POST", body)).status, JSON.stringify(body)).toBe(400);
  }
});

test("burrow writes reject bad title and viewport types", async () => {
  expect((await call("/burrows", "POST", { title: 1 })).status).toBe(400);

  const path = `/burrows/${fixtureBurrow.id}`;
  expect((await call(path, "PATCH", { viewport: { x: 0, y: 0, zoom: 0 } })).status).toBe(400);
  expect((await call(path, "PATCH", { title: "" })).status).toBe(400);
});

test("node patches reject bad titles, positions and sizes", async () => {
  const path = "/nodes/node_root";
  const cases: unknown[] = [
    {},
    { title: 1 },
    { position: { x: "0", y: 1 } },
    { position: { x: 0, y: "1" } },
    { size: { width: 0, height: 10 } },
    { size: { width: 0.4, height: 10 } },
    { size: { width: 10, height: Infinity } },
  ];
  for (const body of cases) {
    expect((await call(path, "PATCH", body)).status, JSON.stringify(body)).toBe(400);
  }
});

test("settings reject unknown enums, out-of-range sizes and bad presets", async () => {
  const cases: unknown[] = [
    {},
    { theme: "blue" },
    { readingSize: 2 },
    { readingSize: "1" },
    { presets: "nope" },
    { presets: { link: "yes" } },
    { presets: { selection: "nope" } },
    { presets: { selection: [{ label: "", instruction: "x" }] } },
    { presets: { followUp: [{ label: "x", instruction: "" }] } },
  ];
  for (const body of cases) {
    expect((await call("/settings", "PATCH", body)).status, JSON.stringify(body)).toBe(400);
  }
  expect((await call("/settings", "PATCH", { readingSize: 1.2 })).status).toBe(200);
});

test("provider setup rejects an unusable base URL before any network call", async () => {
  const cases: unknown[] = [
    { baseUrl: "not a url", model: "m", apiKey: "k" },
    { baseUrl: "ftp://example.com", model: "m", apiKey: "k" },
    { baseUrl: "https://example.com", model: "", apiKey: "k" },
  ];
  for (const body of cases) {
    expect((await call("/settings/model", "POST", body)).status, JSON.stringify(body)).toBe(400);
  }
});

test("push routes reject missing and non-https endpoints", async () => {
  expect((await call("/push/status")).status).toBe(400);
  expect(
    (await call("/push/subscription", "POST", { endpoint: "http://x", p256dh: "p", auth: "a" }))
      .status,
  ).toBe(400);
  expect(
    (await call("/push/subscription", "POST", { endpoint: "https://x", p256dh: "", auth: "a" }))
      .status,
  ).toBe(400);
  expect((await call("/push/subscription", "DELETE", {})).status).toBe(400);
  expect((await call("/push/test", "POST", { endpoint: "http://x" })).status).toBe(400);
  expect((await call("/push/test", "POST", { endpoint: "https://x", testId: 1 })).status).toBe(400);
});

test("asset reads reject missing and non-http URLs", async () => {
  expect((await call("/nodes/node_root/assets")).status).toBe(400);
  expect((await call("/nodes/node_root/assets?url=ftp%3A%2F%2Fx")).status).toBe(400);
  expect((await call("/nodes/node_root/assets?url=https%3A%2F%2Fexample.com%2Fa.png")).status).toBe(
    404,
  );
});

test("auth rejects a malformed email", async () => {
  expect((await call("/auth/email", "POST", {})).status).toBe(400);
  expect((await call("/auth/email", "POST", { email: "nope" })).status).toBe(400);
});
