import { createReadStream, existsSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { Hono } from "hono";
import type { Recap, RecapDetail, RecapScript } from "@burrowai/types";
import type { AuthEnv } from "../auth.ts";
import { removeRecapAudio } from "../audio.ts";
import { deleteRecap, getRecap, listRecaps, type StoredRecap } from "../db.ts";
import { cancelRecap, jobView, recapJob, startRecap } from "../recap.ts";

export const recapRoutes = new Hono<AuthEnv>();

const titleOf = (script: string): string | undefined => {
  try {
    const parsed = JSON.parse(script) as RecapScript;
    return typeof parsed.title === "string" ? parsed.title : undefined;
  } catch {
    return undefined;
  }
};

const recapView = (recap: StoredRecap): Recap => {
  const state = recap.audioPath
    ? "ready"
    : recap.error
      ? "failed"
      : recap.script
        ? "synthesizing"
        : "scripting";
  const title = recap.script ? titleOf(recap.script) : undefined;
  return {
    id: recap.id,
    burrowId: recap.burrowId,
    createdAt: recap.createdAt,
    state,
    ...(title ? { title } : {}),
    ...(recap.error ? { error: recap.error } : {}),
  };
};

recapRoutes.post("/:id/recaps", (c) => {
  const userId = c.get("userId");
  const started = startRecap(userId, c.get("email"), c.req.param("id"));
  if ("error" in started) return c.json({ error: started.error }, started.status);
  const stored = getRecap(userId, started.job.burrowId, started.job.recapId);
  if (!stored) return c.json({ error: "burrow not found" }, 404);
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
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (match[1] === "" && match[2] === "")) {
    return c.body(null, 416, { "content-range": `bytes */${size}` });
  }
  const suffix = match[1] === "";
  const start = suffix ? Math.max(0, size - Number(match[2])) : Number(match[1]);
  const requestedEnd = !suffix && match[2] ? Number(match[2]) : size - 1;
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(requestedEnd) ||
    start < 0 ||
    start > size - 1 ||
    requestedEnd < start
  ) {
    return c.body(null, 416, { "content-range": `bytes */${size}` });
  }
  const end = Math.min(requestedEnd, size - 1);
  return c.body(
    Readable.toWeb(createReadStream(audioPath, { start, end })) as ReadableStream,
    206,
    {
      ...headers,
      "content-length": String(end - start + 1),
      "content-range": `bytes ${start}-${end}/${size}`,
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
