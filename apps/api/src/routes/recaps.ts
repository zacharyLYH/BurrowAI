import { createReadStream, existsSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { Hono } from "hono";
import type { Recap, RecapDetail, RecapScript, RecapState } from "@burrowai/types";
import type { AuthEnv } from "../auth.ts";
import { removeRecapAudio } from "../audio.ts";
import { deleteRecap, getRecap, listRecaps, type StoredRecap } from "../db.ts";
import { cancelRecap, jobView, recapJob, retryRecap, startRecap } from "../recap.ts";

export const recapRoutes = new Hono<AuthEnv>();

const titleOf = (script: string): string | undefined => {
  try {
    const parsed = JSON.parse(script) as RecapScript;
    return typeof parsed.title === "string" ? parsed.title : undefined;
  } catch {
    return undefined;
  }
};

const recapStateOf = (recap: StoredRecap): RecapState => {
  if (recap.audioPath) return "ready";
  if (recap.error) return "failed";
  return recap.script ? "synthesizing" : "scripting";
};

const recapView = (recap: StoredRecap): Recap => {
  const title = recap.script ? titleOf(recap.script) : undefined;
  return {
    id: recap.id,
    burrowId: recap.burrowId,
    createdAt: recap.createdAt,
    state: recapStateOf(recap),
    ...(title ? { title } : {}),
    ...(recap.error ? { error: recap.error } : {}),
  };
};

// `bytes=start-end`, `bytes=start-`, and the suffix form `bytes=-length` all
// scrub. Null means the header asked for something outside the file.
const parseByteRange = (rangeHeader: string, size: number): { start: number; end: number } | null => {
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
  if (!match || (match[1] === "" && match[2] === "")) return null;
  const suffix = match[1] === "";
  const start = suffix ? Math.max(0, size - Number(match[2])) : Number(match[1]);
  const requestedEnd = !suffix && match[2] ? Number(match[2]) : size - 1;
  const isValid =
    Number.isInteger(start) &&
    Number.isInteger(requestedEnd) &&
    start >= 0 &&
    start < size &&
    requestedEnd >= start;
  return isValid ? { start, end: Math.min(requestedEnd, size - 1) } : null;
};

recapRoutes.post("/:id/recaps", (c) => {
  const userId = c.get("userId");
  const started = startRecap(userId, c.get("email"), c.req.param("id"));
  if ("error" in started) return c.json({ error: started.error }, started.status);
  const stored = getRecap(userId, started.job.burrowId, started.job.recapId);
  if (!stored) return c.json({ error: "burrow not found" }, 404);
  return c.json({ recap: recapView(stored), job: jobView(started.job) }, 202);
});

// Retry keeps the failed row and moves it back through the same job states.
recapRoutes.post("/:id/recaps/:recapId/retry", (c) => {
  const userId = c.get("userId");
  const started = retryRecap(
    userId,
    c.get("email"),
    c.req.param("id"),
    c.req.param("recapId"),
  );
  if ("error" in started) return c.json({ error: started.error }, started.status);
  const stored = getRecap(userId, started.job.burrowId, started.job.recapId);
  if (!stored) return c.json({ error: "recap not found" }, 404);
  return c.json({ recap: recapView(stored), job: jobView(started.job) }, 202);
});

// List newest first with the live job, if one is running for this burrow.
recapRoutes.get("/:id/recaps", (c) => {
  const burrowId = c.req.param("id");
  const stored = listRecaps(c.get("userId"), burrowId);
  if (!stored) return c.json({ error: "burrow not found" }, 404);
  const job = recapJob(burrowId);
  return c.json({ recaps: stored.map(recapView), job: job ? jobView(job) : null });
});

recapRoutes.get("/:id/recaps/:recapId", (c) => {
  const stored = getRecap(c.get("userId"), c.req.param("id"), c.req.param("recapId"));
  if (!stored) return c.json({ error: "not found" }, 404);
  const script = stored.script ? (JSON.parse(stored.script) as RecapScript) : undefined;
  return c.json({ recap: { ...recapView(stored), ...(script ? { script } : {}) } satisfies RecapDetail });
});

// Immutable audio: ranges for scrubbing, a year of private cache for reloads.
recapRoutes.get("/:id/recaps/:recapId/audio", (c) => {
  const stored = getRecap(c.get("userId"), c.req.param("id"), c.req.param("recapId"));
  if (!stored?.audioPath || !existsSync(stored.audioPath)) {
    return c.json({ error: "not found" }, 404);
  }
  const audioPath = stored.audioPath;
  const size = statSync(audioPath).size;
  const headers = {
    "content-type": "audio/mpeg",
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=31536000, immutable",
  };
  const range = c.req.header("range");
  if (!range) {
    return c.body(Readable.toWeb(createReadStream(audioPath)) as ReadableStream, 200, {
      ...headers,
      "content-length": String(size),
    });
  }

  // `bytes=start-end` and the suffix form `bytes=-length` both scrub.
  const byteRange = parseByteRange(range, size);
  if (!byteRange) {
    return c.body(null, 416, { "content-range": `bytes */${size}` });
  }
  return c.body(
    Readable.toWeb(
      createReadStream(audioPath, { start: byteRange.start, end: byteRange.end }),
    ) as ReadableStream,
    206,
    {
      ...headers,
      "content-length": String(byteRange.end - byteRange.start + 1),
      "content-range": `bytes ${byteRange.start}-${byteRange.end}/${size}`,
    },
  );
});

recapRoutes.delete("/:id/recaps/:recapId", (c) => {
  const burrowId = c.req.param("id");
  const removed = deleteRecap(c.get("userId"), burrowId, c.req.param("recapId"));
  if (!removed) return c.json({ error: "not found" }, 404);
  cancelRecap(burrowId, removed.id);
  removeRecapAudio(removed.id);
  return c.body(null, 204);
});
