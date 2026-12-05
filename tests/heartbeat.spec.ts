import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { parseEvents } from "@burrowai/types";
import { remoteCookie } from "./api-auth.ts";
import { seedDemo } from "./seed.ts";
import { startApi, type SpawnedApi } from "./spawn-api.ts";

// A proxy drops an SSE connection that stays quiet too long. While the model
// sleeps, the relay must keep writing comment frames so the socket stays open.
const DATA_DIR = mkdtempSync(join(tmpdir(), "burrowai-heartbeat-"));
const PORT = 9200 + Math.floor(Math.random() * 90);
const URL = `http://127.0.0.1:${PORT}`;

let api: SpawnedApi | undefined;
let cookie = "";

test.beforeAll(async () => {
  seedDemo(DATA_DIR);
  // Pin the deadlines so a dev shell's env cannot shorten the run under the pings.
  api = await startApi({
    dataDir: DATA_DIR,
    port: PORT,
    env: { SSE_HEARTBEAT_MS: "50", LLM_TIMEOUT_MS: "30000", RUN_TIMEOUT_MS: "480000" },
  });
});

test.afterAll(async () => {
  await api?.stop();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

test("a quiet run is kept alive with comment frames", async () => {
  cookie = await remoteCookie(URL);
  const response = await fetch(`${URL}/ask`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      parentId: "node_root",
      // The mock sleeps 1.5s on this ask: one deliberate idle gap.
      origin: { question: "Why double per RTT?" },
    }),
  });
  const text = await response.text();

  // Ping frames are comments, so they warm the socket without adding events.
  expect(text).toContain(": ping");
  // They must not disturb the data frames the client parses.
  const events = parseEvents(text);
  expect(events.at(-1)?.type).toBe("node.done");
});
