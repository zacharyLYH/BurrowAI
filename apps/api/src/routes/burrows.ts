import { rmSync } from "node:fs";
import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import {
  createBurrow,
  deleteBurrow,
  getBurrow,
  listBurrows,
  patchBurrow,
  recapAudioPaths,
} from "../db.ts";
import { cancelRecaps } from "../recap.ts";
import { cancelBurrow } from "../runs.ts";
import { trace } from "../trace.ts";
import { parseBurrowCreate, parseBurrowPatch } from "../validation.ts";

export const burrowRoutes = new Hono<AuthEnv>();

const DUPLICATE_TITLE_MESSAGE = "A burrow with that title already exists";

// The unique index is the one authority for title collisions.
const guardUniqueTitle = <T>(writeOperation: () => T): { written: T } | { duplicate: true } => {
  try {
    return { written: writeOperation() };
  } catch (writeCause) {
    if (
      writeCause instanceof Error &&
      writeCause.message.includes("burrows_unique_title")
    ) {
      return { duplicate: true };
    }
    throw writeCause;
  }
};

burrowRoutes.get("/", (c) => c.json({ burrows: listBurrows(c.get("userId")) }));

burrowRoutes.post("/", async (c) => {
  const parsedCreate = parseBurrowCreate(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsedCreate) return c.json({ error: parsedCreate.error }, 400);
  const { title } = parsedCreate.body;
  const createResult = await trace.traced("burrow.create", { title }, async () =>
    guardUniqueTitle(() => createBurrow(c.get("userId"), title)),
  );
  if ("duplicate" in createResult) return c.json({ error: DUPLICATE_TITLE_MESSAGE }, 409);
  return c.json({ burrow: createResult.written }, 201);
});

burrowRoutes.get("/:id", (c) => {
  const burrow = getBurrow(c.get("userId"), c.req.param("id"));
  return burrow ? c.json(burrow) : c.json({ error: "not found" }, 404);
});

burrowRoutes.delete("/:id", async (c) => {
  const burrowId = c.req.param("id");
  const userId = c.get("userId");
  const deleted = await trace.traced("burrow.delete", { burrow: burrowId }, async () => {
    // Stop live answers and recaps before the rows they write to disappear.
    cancelBurrow(userId, burrowId);
    cancelRecaps(burrowId);
    const audioPaths = recapAudioPaths(burrowId);
    const wasDeleted = deleteBurrow(userId, burrowId);
    // Rows cascade; the MP3s on disk do not.
    if (wasDeleted) for (const audioPath of audioPaths) rmSync(audioPath, { force: true });
    return wasDeleted;
  });
  if (!deleted) return c.json({ error: "burrow not found" }, 404);
  return c.body(null, 204);
});

burrowRoutes.patch("/:id", async (c) => {
  const parsedPatch = parseBurrowPatch(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsedPatch) return c.json({ error: parsedPatch.error }, 400);

  const patchResult = await trace.traced("burrow.patch", {}, async () =>
    guardUniqueTitle(() => patchBurrow(c.get("userId"), c.req.param("id"), parsedPatch.body)),
  );
  if ("duplicate" in patchResult)
    return c.json({ error: DUPLICATE_TITLE_MESSAGE }, 409);
  return patchResult.written
    ? c.json({ burrow: patchResult.written })
    : c.json({ error: "burrow not found" }, 404);
});
