import { Hono, type Context } from "hono";
import type { AuthEnv } from "../auth.ts";
import {
  deleteBranch,
  getAssetById,
  getAssetByUrl,
  getNode,
  patchNode,
  restoreBranch,
  type StoredAsset,
} from "../db.ts";
import { cancelRun } from "../runs.ts";
import { log } from "../log.ts";
import { streamNode } from "../stream.ts";
import { parseAssetUrl, parseNodePatch } from "../validation.ts";

export const nodeRoutes = new Hono<AuthEnv>();

const serve = (c: Context<AuthEnv>, asset: StoredAsset) => {
  const thumb = c.req.query("thumb") === "1";
  const encoded = thumb ? asset.thumbBase64 : asset.dataBase64;
  if (!encoded) return c.json({ error: "not found" }, 404);
  const body = Buffer.from(encoded, "base64");
  const filename = asset.name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  // SVG can execute script; serve it as a download, never inline.
  const inline = asset.mime !== "image/svg+xml";
  return c.body(body, 200, {
    "content-type": thumb ? "image/webp" : asset.mime,
    "content-disposition": `${inline ? "inline" : "attachment"}; filename="${filename}"`,
    "content-length": String(body.length),
    "cache-control": "private, max-age=3600",
    "x-content-type-options": "nosniff",
  });
};

// A downloaded source opens by `?url=`; an upload by its trailing uuid.
// Both raw shapes share one serve path.
nodeRoutes.get("/:id/assets", (c) => {
  const parsed = parseAssetUrl(c.req.query("url"));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  // Assets are scoped to the owner, so a foreign node is a 404.
  const asset = getAssetByUrl(c.get("userId"), c.req.param("id"), parsed.url);
  return asset ? serve(c, asset) : c.json({ error: "not found" }, 404);
});

nodeRoutes.get("/:id/assets/:key", (c) => {
  const nodeId = c.req.param("id");
  const id = c.req.param("key").split(".")[0];
  const asset = getAssetById(c.get("userId"), nodeId, id);
  return asset ? serve(c, asset) : c.json({ error: "not found" }, 404);
});

nodeRoutes.patch("/:id", async (c) => {
  const parsed = parseNodePatch(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  const node = patchNode(c.get("userId"), c.req.param("id"), parsed.body);
  return node ? c.json({ node }) : c.json({ error: "node not found" }, 404);
});

nodeRoutes.delete("/:id", (c) => {
  const userId = c.get("userId");
  const nodeId = c.req.param("id");
  const ids = deleteBranch(userId, nodeId);
  if (!ids) return c.json({ error: "node not found" }, 404);
  for (const id of ids) cancelRun(userId, id);
  log("node.delete", { email: c.get("email"), node: nodeId, branch: ids.length });
  return c.json({ ids });
});

nodeRoutes.post("/:id/restore", (c) => {
  const nodeId = c.req.param("id");
  const restored = restoreBranch(c.get("userId"), nodeId);
  if ("error" in restored) {
    return c.json({ error: restored.error }, restored.error === "root exists" ? 409 : 404);
  }
  const { ids } = restored;
  if (ids.length) log("node.restore", { email: c.get("email"), node: nodeId, branch: ids.length });
  return c.json({ ids });
});

nodeRoutes.get("/:id/stream", streamNode);

nodeRoutes.post("/:id/cancel", (c) => {
  const userId = c.get("userId");
  const nodeId = c.req.param("id");
  if (!getNode(userId, nodeId)) return c.json({ error: "node not found" }, 404);
  cancelRun(userId, nodeId);
  log("node.cancel", { email: c.get("email"), node: nodeId });
  return c.json({ ok: true });
});
