import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { fixtureBurrow } from "./fixtures.ts";
import { mockProviderCalls, recapScript, resetMockProvider } from "./mock-provider.ts";
import { resetTts } from "./mock-tts.ts";
import { seedDemo } from "./seed.ts";

// Boot recovery is a process boundary, so this spec owns a throwaway DATA_DIR
// and imports the real API modules after pointing them at it.
const hasFfmpeg = (() => {
  try {
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

let dataDir = "";
let api: typeof import("../apps/api/src/recap.ts");
let database: typeof import("../apps/api/src/db.ts");

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "burrowai-recovery-"));
  process.env.DATA_DIR = dataDir;
  process.env.ALLOW_PRIVATE_PROVIDERS = "1";
  process.env.TRACE_STDOUT = "0";
  seedDemo(dataDir);
  database = await import("../apps/api/src/db.ts");
  api = await import("../apps/api/src/recap.ts");
});

test.afterAll(() => {
  delete process.env.DATA_DIR;
  delete process.env.ALLOW_PRIVATE_PROVIDERS;
  delete process.env.TRACE_STDOUT;
  rmSync(dataDir, { recursive: true, force: true });
});

test.beforeEach(async () => {
  test.skip(!hasFfmpeg, "ffmpeg is required for recap audio");
  await resetMockProvider();
  await resetTts();
  for (const recap of database.listRecaps(fixtureBurrow.userId, fixtureBurrow.id) ?? []) {
    database.deleteRecapRow(recap.id);
  }
  rmSync(recapsDir(), { recursive: true, force: true });
});

// db.ts resolves DATA_DIR once, when it is first imported in this worker. An
// earlier in-process spec may have imported it first, so audio paths must come
// from the module resumeRecaps actually reads, not from this spec's env var.
const recapsDir = () => join(database.dataDir, "recaps");

const waitForReady = async (recapId: string) => {
  await expect
    .poll(() => database.recapById(recapId)?.audioPath, { timeout: 30_000 })
    .toBeTruthy();
  // The job leaves the map just after the audio path lands.
  await expect.poll(() => api.recapJob(fixtureBurrow.id)).toBeNull();
};

const recapAudioPath = (recapId: string) => join(recapsDir(), `${recapId}.mp3`);

test("boot deletes audio whose recap row is gone and keeps live audio", async () => {
  const recap = database.createRecap(fixtureBurrow.userId, fixtureBurrow.id)!;
  const live = recapAudioPath(recap.id);
  const orphan = recapAudioPath("orphan");
  mkdirSync(recapsDir(), { recursive: true });
  writeFileSync(live, "audio");
  writeFileSync(orphan, "audio");
  database.setRecapAudio(recap.id, live);

  api.resumeRecaps();

  expect(existsSync(live)).toBe(true);
  expect(existsSync(orphan)).toBe(false);
  expect(database.recapById(recap.id)?.audioPath).toBe(live);
});

test("boot rebuilds audio from an accepted script without calling the model", async () => {
  const recap = database.createRecap(fixtureBurrow.userId, fixtureBurrow.id)!;
  database.setRecapScript(recap.id, JSON.stringify(recapScript()));

  api.resumeRecaps();
  await waitForReady(recap.id);

  expect((await mockProviderCalls())).toHaveLength(0);
  expect(JSON.parse(database.recapById(recap.id)!.script).title).toBe(
    "TCP and QUIC, side by side",
  );
});

test("boot leaves a failed recap alone and keeps its reason", async () => {
  const recap = database.createRecap(fixtureBurrow.userId, fixtureBurrow.id)!;
  database.setRecapError(recap.id, "Speech failed after 3 tries");

  api.resumeRecaps();

  expect(database.recapById(recap.id)).toMatchObject({
    error: "Speech failed after 3 tries",
    audioPath: null,
  });
  expect(api.recapJob(fixtureBurrow.id)).toBeNull();
  expect(await mockProviderCalls()).toHaveLength(0);
});

test("boot regenerates the script when the crash left an empty draft", async () => {
  const recap = database.createRecap(fixtureBurrow.userId, fixtureBurrow.id)!;

  api.resumeRecaps();
  await waitForReady(recap.id);

  const calls = await mockProviderCalls();
  expect(calls.filter((entry) => entry.system.includes("## Recap writer"))).toHaveLength(1);
  expect(calls.filter((entry) => entry.system.includes("## Recap critic"))).toHaveLength(1);
  expect(JSON.parse(database.recapById(recap.id)!.script).turns).toHaveLength(
    recapScript().turns.length,
  );
});
