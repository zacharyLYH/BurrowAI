import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import { createBurrow, deleteBurrow, getBurrow, listBurrows, patchBurrow } from "../db.ts";
import { log } from "../log.ts";
import { cancelBurrow } from "../runs.ts";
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
  const createResult = guardUniqueTitle(() => createBurrow(c.get("userId"), title));
  if ("duplicate" in createResult) return c.json({ error: DUPLICATE_TITLE_MESSAGE }, 409);
  log("burrow.create", {
    email: c.get("email"),
    burrow: createResult.written.id,
    title,
  });
  return c.json({ burrow: createResult.written }, 201);
});

burrowRoutes.get("/:id", (c) => {
  const burrow = getBurrow(c.get("userId"), c.req.param("id"));
  return burrow ? c.json(burrow) : c.json({ error: "not found" }, 404);
});

burrowRoutes.delete("/:id", (c) => {
  const burrowId = c.req.param("id");
  const userId = c.get("userId");
  // Stop live answers before the cards they write to disappear.
  cancelBurrow(userId, burrowId);
  if (!deleteBurrow(userId, burrowId)) return c.json({ error: "burrow not found" }, 404);
  log("burrow.delete", { email: c.get("email"), burrow: burrowId });
  return c.body(null, 204);
});

burrowRoutes.patch("/:id", async (c) => {
  const parsedPatch = parseBurrowPatch(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsedPatch) return c.json({ error: parsedPatch.error }, 400);

  const patchResult = guardUniqueTitle(() =>
    patchBurrow(c.get("userId"), c.req.param("id"), parsedPatch.body),
  );
  if ("duplicate" in patchResult)
    return c.json({ error: DUPLICATE_TITLE_MESSAGE }, 409);
  return patchResult.written
    ? c.json({ burrow: patchResult.written })
    : c.json({ error: "burrow not found" }, 404);
});
