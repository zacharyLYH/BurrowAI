import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { Recap, RecapDetail, RecapJob } from "@burrowai/types";
import { remoteCookie } from "./api-auth.ts";
import {
  addCard,
  clearProviders,
  clearTts,
  readBurrowTraces,
  readSpans,
  recapAudioPath,
  removeCardsWithMarkdown,
  resetDemoBurrow,
} from "./db.ts";
import { fixtureBurrow, fixtureNodes } from "./fixtures.ts";
import { mockProviderCalls, recapScript, resetMockProvider } from "./mock-provider.ts";
import { resetTts, ttsRequests } from "./mock-tts.ts";

// Runs against the same API the browser uses, so the job is truly out of band.
const API = "http://localhost:8787";
const TURNS = recapScript().turns.length;
const hasFfmpeg = (() => {
  try {
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

let cookie = "";

test.beforeAll(async () => {
  cookie = await remoteCookie(API);
});

test.beforeEach(async () => {
  test.skip(!hasFfmpeg, "ffmpeg is required for recap audio");
  resetDemoBurrow();
  await resetTts();
});

const call = (path: string, init: RequestInit = {}) =>
  fetch(`${API}${path}`, {
    ...init,
    headers: { cookie, ...(init.headers as Record<string, string> | undefined) },
  });

const post = (path: string) =>
  call(path, { method: "POST", headers: { "content-type": "application/json" } });

type RecapsPayload = { recaps: Recap[]; job: RecapJob | null };

const list = async (burrowId = fixtureBurrow.id) =>
  (await (await call(`/burrows/${burrowId}/recaps`)).json()) as RecapsPayload;

const startRecap = async (burrowId = fixtureBurrow.id) => {
  const response = await post(`/burrows/${burrowId}/recaps`);
  return {
    status: response.status,
    body: (await response.json()) as { error?: string; recap?: Recap; job?: RecapJob },
  };
};

const retryRecap = async (recapId: string, burrowId = fixtureBurrow.id) => {
  const response = await post(`/burrows/${burrowId}/recaps/${recapId}/retry`);
  return {
    status: response.status,
    body: (await response.json()) as { error?: string; recap?: Recap; job?: RecapJob },
  };
};

// The root attrs carry the recap id once the run closes, so stale traces from
// earlier specs cannot satisfy a poll.
const recapTrace = (recapId: string) =>
  readBurrowTraces(fixtureBurrow.id).find((trace) => trace.attrs_json.includes(recapId));
const attrsOf = (row: { attrs_json: string }) => JSON.parse(row.attrs_json) as Record<string, unknown>;

// A job ends either accepted (job clears, a ready row appears) or failed.
const settle = async (burrowId = fixtureBurrow.id) => {
  for (let attempt = 0; attempt < 300; attempt++) {
    const payload = await list(burrowId);
    if (payload.job?.state === "failed") return payload;
    if (payload.job === null && payload.recaps.some((recap) => recap.state === "ready")) {
      return payload;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("recap did not settle");
};

const audioPath = (recapId: string, burrowId = fixtureBurrow.id) =>
  `/burrows/${burrowId}/recaps/${recapId}/audio`;

const durationOf = (recapId: string) =>
  Number(
    execFileSync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=nw=1:nk=1",
      recapAudioPath(recapId),
    ])
      .toString()
      .trim(),
  );

test("one request produces a script, ranged audio and a second recap", async () => {
  const started = await startRecap();
  expect(started.status).toBe(202);

  const settled = await settle();
  expect(settled.job).toBeNull();
  expect(settled.recaps).toHaveLength(1);
  const recap = settled.recaps[0];
  expect(recap.state).toBe("ready");
  expect(recap.title).toBe("TCP and QUIC, side by side");

  const detail = (await (
    await call(`/burrows/${fixtureBurrow.id}/recaps/${recap.id}`)
  ).json()) as { recap: RecapDetail };
  expect(detail.recap.script?.turns).toHaveLength(TURNS);
  expect(detail.recap.script?.turns[0].speaker).toBe("mira");

  // Turns are joined with 200 ms gaps and head/tail padding.
  const duration = durationOf(recap.id);
  expect(duration).toBeGreaterThan(0.2 + TURNS * 0.25);
  expect(duration).toBeLessThan(0.2 + TURNS * 0.45 + 1);

  const full = await call(audioPath(recap.id));
  expect(full.status).toBe(200);
  expect(full.headers.get("content-type")).toBe("audio/mpeg");
  expect(full.headers.get("accept-ranges")).toBe("bytes");
  expect(full.headers.get("cache-control")).toContain("immutable");
  const bytes = Buffer.from(await full.arrayBuffer());
  expect(bytes.length).toBeGreaterThan(1000);

  const ranged = await call(audioPath(recap.id), { headers: { range: "bytes=0-99" } });
  expect(ranged.status).toBe(206);
  expect(ranged.headers.get("content-length")).toBe("100");
  expect(ranged.headers.get("content-range")).toMatch(new RegExp(`^bytes 0-99/${bytes.length}$`));

  const invalid = await call(audioPath(recap.id), { headers: { range: "bytes=99999999-" } });
  expect(invalid.status).toBe(416);
  expect(invalid.headers.get("content-range")).toBe(`bytes */${bytes.length}`);

  // A second ask is a new row and a new file; nothing is overwritten.
  expect((await startRecap()).status).toBe(202);
  const again = await settle();
  expect(again.recaps).toHaveLength(2);
  expect(new Set(again.recaps.map((item) => item.id)).size).toBe(2);
  expect(existsSync(recapAudioPath(recap.id))).toBe(true);
  expect(existsSync(recapAudioPath(again.recaps[0].id))).toBe(true);
});

test("tracing separates writer, critic and their provider attempts", async () => {
  const started = await startRecap();
  expect(started.status).toBe(202);
  const recapId = started.body.recap!.id;
  await settle();
  await expect.poll(() => recapTrace(recapId)?.status ?? "missing").toBe("ok");

  const trace = recapTrace(recapId)!;
  const spans = readSpans(trace.trace_id);
  const writers = spans.filter((span) => span.name === "recap.writer");
  const critics = spans.filter((span) => span.name === "recap.critic");
  expect(writers).toHaveLength(1);
  expect(critics).toHaveLength(1);

  expect(attrsOf(writers[0])).toMatchObject({
    round: 1,
    revision: false,
    cards: fixtureNodes.length,
    turns: TURNS,
    title: "TCP and QUIC, side by side",
  });
  expect(attrsOf(writers[0]).words).toBeGreaterThan(600);
  expect(attrsOf(critics[0])).toMatchObject({
    round: 1,
    issues: 0,
    blockers: 0,
    majors: 0,
    minors: 0,
    categories: [],
    problems: [],
  });
  expect(attrsOf(trace)).toMatchObject({
    recap: recapId,
    rounds: 1,
    turns: TURNS,
    snapshotCards: fixtureNodes.length,
  });
  expect(attrsOf(trace).snapshotWords).toBeGreaterThan(0);

  // Every provider attempt belongs to one agent span, never to the bare root.
  const attempts = spans.filter((span) => span.name === "model.attempt");
  expect(attempts).toHaveLength(2);
  for (const attempt of attempts) {
    expect([writers[0].span_id, critics[0].span_id]).toContain(attempt.parent_span_id);
  }
});

test("a failed speech turn is retried alone, never the whole recap", async () => {
  addCard("zzttsfail");
  await resetTts();

  expect((await startRecap()).status).toBe(202);
  const settled = await settle();
  expect(settled.recaps[0]?.state).toBe("ready");

  const requests = await ttsRequests();
  // Twelve turns plus one retry of the first turn.
  expect(requests).toHaveLength(TURNS + 1);
  expect(new Set(requests.map((request) => request.voice))).toEqual(
    new Set(["af_heart", "am_michael"]),
  );
});

test("speech that never recovers fails the job and keeps only the script", async () => {
  addCard("zzttsalwaysfail");

  expect((await startRecap()).status).toBe(202);
  const settled = await settle();
  expect(settled.job?.state).toBe("failed");
  expect(settled.job?.detail).toContain("Speech failed after 3 tries");
  // Boundary one held: the accepted script survives for a TTS-only retry.
  expect(settled.recaps).toHaveLength(1);
  expect(settled.recaps[0].state).toBe("failed");
  expect(settled.recaps[0].error).toContain("Speech failed after 3 tries");
  expect(
    (
      await (
        await call(`/burrows/${fixtureBurrow.id}/recaps/${settled.recaps[0].id}`)
      ).json()
    ).recap.script?.turns,
  ).toHaveLength(TURNS);
  // Only the first turn was attempted, three times.
  expect(await ttsRequests()).toHaveLength(3);
});

test("a blocker keeps the failed draft row with its reason", async () => {
  addCard("zzrecapblock");

  expect((await startRecap()).status).toBe(202);
  const settled = await settle();
  expect(settled.job?.state).toBe("failed");
  expect(settled.job?.detail).toContain("Recap failed review");
  // Never publish a rejected draft, but never erase the attempt either.
  expect(settled.recaps).toHaveLength(1);
  expect(settled.recaps[0]).toMatchObject({ state: "failed" });
  expect(settled.recaps[0].error).toContain("Recap failed review");
  const detail = (await (
    await call(`/burrows/${fixtureBurrow.id}/recaps/${settled.recaps[0].id}`)
  ).json()) as { recap: RecapDetail };
  expect(detail.recap.error).toContain("Recap failed review");
  expect(detail.recap.script).toBeUndefined();
});

test("retry reuses the failed row and moves it back through the job states", async () => {
  addCard("zzrecapblock");

  const started = await startRecap();
  expect(started.status).toBe(202);
  const recapId = started.body.recap!.id;
  const failed = await settle();
  expect(failed.recaps).toHaveLength(1);
  expect(failed.recaps[0].id).toBe(recapId);

  const retried = await retryRecap(recapId);
  expect(retried.status).toBe(202);
  expect(retried.body.job?.recapId).toBe(recapId);
  // The row flipped back to pending in place; its old reason is cleared.
  expect(retried.body.recap).toMatchObject({ id: recapId, state: "scripting" });
  expect(retried.body.recap?.error).toBeUndefined();

  const again = await settle();
  expect(again.recaps).toHaveLength(1);
  expect(again.recaps[0]).toMatchObject({ id: recapId, state: "failed" });
  expect(again.recaps[0].error).toContain("Recap failed review");

  // A retry is its own run, linked to the same recap row.
  const traces = readBurrowTraces(fixtureBurrow.id).filter((row) =>
    row.attrs_json.includes(recapId),
  );
  expect(traces.at(-1)?.trigger).toBe("retry");
});

test("retry can turn the same failed row into a ready recap", async () => {
  addCard("zzrecapblock");

  const started = await startRecap();
  expect(started.status).toBe(202);
  const recapId = started.body.recap!.id;
  expect((await settle()).recaps[0]).toMatchObject({ id: recapId, state: "failed" });

  // Remove the card that made the first attempt fail; retry re-reads the burrow.
  removeCardsWithMarkdown("zzrecapblock");
  const retried = await retryRecap(recapId);
  expect(retried.status).toBe(202);
  expect(retried.body.recap).toMatchObject({ id: recapId, state: "scripting" });

  const ready = await settle();
  expect(ready.job).toBeNull();
  expect(ready.recaps).toHaveLength(1);
  expect(ready.recaps[0]).toMatchObject({
    id: recapId,
    state: "ready",
    title: "TCP and QUIC, side by side",
  });
  expect(ready.recaps[0].error).toBeUndefined();
  expect(existsSync(recapAudioPath(recapId))).toBe(true);
});

test("only failed recaps can be retried", async () => {
  const started = await startRecap();
  expect(started.status).toBe(202);
  const recapId = started.body.recap!.id;
  expect((await settle()).recaps[0]?.state).toBe("ready");

  const ready = await retryRecap(recapId);
  expect(ready.status).toBe(409);
  expect(ready.body.error).toBe("This recap already has audio.");

  expect((await retryRecap("missing")).status).toBe(404);
  expect((await retryRecap(recapId, "burrow_second")).status).toBe(404);
});

test("a major that never clears fails after three critique rounds", async () => {
  addCard("zzrecapmajor3");
  await resetMockProvider();

  const started = await startRecap();
  expect(started.status).toBe(202);
  const recapId = started.body.recap!.id;
  const settled = await settle();
  expect(settled.job?.state).toBe("failed");
  expect(settled.recaps).toHaveLength(1);
  expect(settled.recaps[0].error).toContain("Recap failed review");

  const calls = await mockProviderCalls();
  expect(calls.filter((entry) => entry.system.includes("## Recap writer"))).toHaveLength(3);
  expect(calls.filter((entry) => entry.system.includes("## Recap critic"))).toHaveLength(3);

  await expect.poll(() => recapTrace(recapId)?.status ?? "missing").toBe("error");
  const trace = recapTrace(recapId)!;
  const spans = readSpans(trace.trace_id);
  const critics = spans.filter((span) => span.name === "recap.critic");
  const writers = spans.filter((span) => span.name === "recap.writer");
  expect(writers).toHaveLength(3);
  expect(critics).toHaveLength(3);
  // Initial draft, then one revision per failed review, with the round that asked for it.
  expect(writers.map(attrsOf)).toMatchObject([
    { round: 1, revision: false },
    { round: 1, revision: true },
    { round: 2, revision: true },
  ]);
  expect(attrsOf(critics[2])).toMatchObject({
    round: 3,
    issues: 1,
    blockers: 0,
    majors: 1,
    problems: ["This summarizes instead of connecting"],
  });
  expect(JSON.parse(trace.error_json!).message).toContain("Recap failed review");
});

test("one invalid writer reply is repaired before the job continues", async () => {
  addCard("zzrecapbadjson");
  await resetMockProvider();

  expect((await startRecap()).status).toBe(202);
  const settled = await settle();
  expect(settled.job).toBeNull();
  expect(settled.recaps[0]?.state).toBe("ready");

  const calls = await mockProviderCalls();
  expect(calls.filter((entry) => entry.system.includes("## Recap writer"))).toHaveLength(2);

  // A repair is one writer span with two provider attempts and the errors.
  await expect.poll(() => recapTrace(settled.recaps[0].id)?.status ?? "missing").toBe("ok");
  const trace = recapTrace(settled.recaps[0].id)!;
  const spans = readSpans(trace.trace_id);
  const writers = spans.filter((span) => span.name === "recap.writer");
  expect(writers).toHaveLength(1);
  expect(
    spans.filter(
      (span) => span.name === "model.attempt" && span.parent_span_id === writers[0].span_id,
    ),
  ).toHaveLength(2);
  expect(JSON.parse(writers[0].events_json)).toContainEqual(
    expect.objectContaining({ name: "validate.errors" }),
  );
});

test("empty and one-card burrows are refused without creating a row", async () => {
  const empty = await startRecap("burrow_second");
  expect(empty.status).toBe(400);
  expect(empty.body.error).toBe("There isn't enough in this burrow to recap yet.");

  addCard("Only card", "burrow_second", null);
  const single = await startRecap("burrow_second");
  expect(single.status).toBe(400);
  expect((await list("burrow_second")).recaps).toHaveLength(0);
});

test("missing model and missing speech fail with specific errors", async () => {
  clearProviders();
  expect((await startRecap()).status).toBe(202);
  const noModel = await settle();
  expect(noModel.job?.detail).toContain("Model not configured");
  expect(noModel.recaps).toHaveLength(1);
  expect(noModel.recaps[0].error).toContain("Model not configured");

  resetDemoBurrow();
  clearTts();
  expect((await startRecap()).status).toBe(202);
  const noSpeech = await settle();
  expect(noSpeech.job?.detail).toContain("Speech is not configured");
  expect(noSpeech.recaps[0]?.state).toBe("failed");
  expect(noSpeech.recaps[0]?.error).toContain("Speech is not configured");
});

test("one generation per burrow; another burrow cannot read the recap", async () => {
  expect((await startRecap()).status).toBe(202);
  expect((await startRecap()).status).toBe(409);

  const settled = await settle();
  const recap = settled.recaps[0];

  const foreign = await call(`/burrows/burrow_second/recaps/${recap.id}`);
  expect(foreign.status).toBe(404);
  expect((await call(`/burrows/burrow_second/recaps/${recap.id}/audio`)).status).toBe(404);
});

test("deleting a recap or its burrow removes the MP3", async () => {
  expect((await startRecap()).status).toBe(202);
  const settled = await settle();
  const deleted = settled.recaps[0];

  expect((await call(`/burrows/${fixtureBurrow.id}/recaps/${deleted.id}`, { method: "DELETE" })).status)
    .toBe(204);
  expect(existsSync(recapAudioPath(deleted.id))).toBe(false);
  expect((await list()).recaps).toHaveLength(0);

  expect((await startRecap()).status).toBe(202);
  const next = (await settle()).recaps[0];
  expect(existsSync(recapAudioPath(next.id))).toBe(true);
  expect((await call(`/burrows/${fixtureBurrow.id}`, { method: "DELETE" })).status).toBe(204);
  expect(existsSync(recapAudioPath(next.id))).toBe(false);
});
