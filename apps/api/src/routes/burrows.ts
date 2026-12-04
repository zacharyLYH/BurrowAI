import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import { createBurrow, deleteBurrow, getBurrow, listBurrows, patchBurrow } from "../db.ts";
import { log } from "../log.ts";
import { cancelBurrow } from "../runs.ts";
import { parseBurrowCreate, parseBurrowPatch } from "../validation.ts";

export const burrowRoutes = new Hono<AuthEnv>();

const DUPLICATE = "A burrow with that title already exists";

// The unique index is the one authority for title collisions.
const guard = <T>(run: () => T): { value: T } | { duplicate: true } => {
  try {
    return { value: run() };
  } catch (cause) {
    if (cause instanceof Error && cause.message.includes("burrows_unique_title")) {
      return { duplicate: true };
    }
    throw cause;
  }
};

burrowRoutes.get("/", (c) => c.json({ burrows: listBurrows(c.get("userId")) }));

burrowRoutes.post("/", async (c) => {
  const parsed = parseBurrowCreate(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  const { title } = parsed.body;
  const result = guard(() => createBurrow(c.get("userId"), title));
  if ("duplicate" in result) return c.json({ error: DUPLICATE }, 409);
  log("burrow.create", { email: c.get("email"), burrow: result.value.id, title });
  return c.json({ burrow: result.value }, 201);
});

burrowRoutes.get("/:id", (c) => {
  const burrow = getBurrow(c.get("userId"), c.req.param("id"));
  return burrow ? c.json(burrow) : c.json({ error: "not found" }, 404);
});

burrowRoutes.delete("/:id", (c) => {
  const id = c.req.param("id");
  const userId = c.get("userId");
  // Stop live answers before the cards they write to disappear.
  cancelBurrow(userId, id);
  if (!deleteBurrow(userId, id)) return c.json({ error: "burrow not found" }, 404);
  log("burrow.delete", { email: c.get("email"), burrow: id });
  return c.body(null, 204);
});

burrowRoutes.patch("/:id", async (c) => {
  const parsed = parseBurrowPatch(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);

  const result = guard(() => patchBurrow(c.get("userId"), c.req.param("id"), parsed.body));
  if ("duplicate" in result) return c.json({ error: DUPLICATE }, 409);
  return result.value
    ? c.json({ burrow: result.value })
    : c.json({ error: "burrow not found" }, 404);
});
