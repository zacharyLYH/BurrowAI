import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { fixtureBurrow } from "./fixtures.ts";
import type { Node as BurrowNode } from "@burrowai/types";
import { remoteCookie } from "./api-auth.ts";
import { readTraces } from "./db.ts";
import { seedDemo } from "./seed.ts";
import { startApi, type SpawnedApi } from "./spawn-api.ts";

// A slow run must not hang forever: the registry aborts it and settles `failed`.
const DATA_DIR = mkdtempSync(join(tmpdir(), "burrowai-timeout-"));
const PORT = 9000 + Math.floor(Math.random() * 90);
const URL = `http://127.0.0.1:${PORT}`;

let api: SpawnedApi | undefined;
let cookie = "";

test.beforeAll(async () => {
  seedDemo(DATA_DIR);
  api = await startApi({
    dataDir: DATA_DIR,
    port: PORT,
    // Pin the trace database: the spec reads exactly this file, so an inherited
    // TRACE_DB_PATH must not redirect the child's writes.
    env: { RUN_TIMEOUT_MS: "100", TRACE_DB_PATH: join(DATA_DIR, "burrowai.db") },
  });
});

const start = async () => {
  if (!cookie) cookie = await remoteCookie(URL);
};

test.afterAll(async () => {
  await api?.stop();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

test("a run that outlives its deadline settles failed", async () => {
  await start();
  const response = await fetch(`${URL}/ask`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      parentId: "node_root",
      origin: { question: "Will this ever finish?" },
    }),
  });
  const text = await response.text();

  expect(text).toContain('"type":"node.error"');
  expect(text).toContain('"status":"failed"');
  expect(text).toContain("Timed out");

  const burrow = (await (await fetch(`${URL}/burrows/${fixtureBurrow.id}`, { headers: { cookie } })).json()) as { nodes: BurrowNode[] };
  const node = burrow.nodes.find((item) => item.origin.question === "Will this ever finish?");
  expect(node?.status).toBe("failed");
  expect(node?.error).toBe("Timed out");

  const tracePath = join(DATA_DIR, "burrowai.db");
  await expect.poll(() => readTraces(node!.id, tracePath)[0]?.status).toBe("timeout");
  const [run] = readTraces(node!.id, tracePath);
  expect(JSON.parse(run.error_json ?? "{}")).toMatchObject({ message: "Timed out" });
});
