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

const serveAsset = (c: Context<AuthEnv>, storedAsset: StoredAsset) => {
  const wantsThumbnail = c.req.query("thumb") === "1";
  const encodedAssetData = wantsThumbnail
    ? storedAsset.thumbBase64
    : storedAsset.dataBase64;
  if (!encodedAssetData) return c.json({ error: "not found" }, 404);
  const assetBytes = Buffer.from(encodedAssetData, "base64");
  const downloadFilename = storedAsset.name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  // SVG can execute script; serve it as a download, never inline.
  const isSafeInline = storedAsset.mime !== "image/svg+xml";
  return c.body(assetBytes, 200, {
    "content-type": wantsThumbnail ? "image/webp" : storedAsset.mime,
    "content-disposition": `${isSafeInline ? "inline" : "attachment"}; filename="${downloadFilename}"`,
    "content-length": String(assetBytes.length),
    "cache-control": "private, max-age=3600",
    "x-content-type-options": "nosniff",
  });
};

// A downloaded source opens by `?url=`; an upload by its trailing uuid.
// Both raw shapes share one serve path.
nodeRoutes.get("/:id/assets", (c) => {
  const parsedAssetUrl = parseAssetUrl(c.req.query("url"));
  if ("error" in parsedAssetUrl) return c.json({ error: parsedAssetUrl.error }, 400);
  // Assets are scoped to the owner, so a foreign node is a 404.
  const storedAsset = getAssetByUrl(
    c.get("userId"),
    c.req.param("id"),
    parsedAssetUrl.url,
  );
  return storedAsset ? serveAsset(c, storedAsset) : c.json({ error: "not found" }, 404);
});

nodeRoutes.get("/:id/assets/:key", (c) => {
  const nodeId = c.req.param("id");
  const assetKey = c.req.param("key").split(".")[0];
  const storedAsset = getAssetById(c.get("userId"), nodeId, assetKey);
  return storedAsset ? serveAsset(c, storedAsset) : c.json({ error: "not found" }, 404);
});

nodeRoutes.patch("/:id", async (c) => {
  const parsedPatch = parseNodePatch(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsedPatch) return c.json({ error: parsedPatch.error }, 400);
  const patchedCard = patchNode(c.get("userId"), c.req.param("id"), parsedPatch.body);
  return patchedCard
    ? c.json({ node: patchedCard })
    : c.json({ error: "node not found" }, 404);
});

nodeRoutes.delete("/:id", (c) => {
  const userId = c.get("userId");
  const nodeId = c.req.param("id");
  const deletedCardIds = deleteBranch(userId, nodeId);
  if (!deletedCardIds) return c.json({ error: "node not found" }, 404);
  for (const deletedCardId of deletedCardIds) cancelRun(userId, deletedCardId);
  log("node.delete", {
    email: c.get("email"),
    node: nodeId,
    branch: deletedCardIds.length,
  });
  return c.json({ ids: deletedCardIds });
});

nodeRoutes.post("/:id/restore", (c) => {
  const nodeId = c.req.param("id");
  const restoreResult = restoreBranch(c.get("userId"), nodeId);
  if ("error" in restoreResult) {
    return c.json(
      { error: restoreResult.error },
      restoreResult.error === "root exists" ? 409 : 404,
    );
  }
  const restoredCardIds = restoreResult.ids;
  if (restoredCardIds.length) {
    log("node.restore", {
      email: c.get("email"),
      node: nodeId,
      branch: restoredCardIds.length,
    });
  }
  return c.json({ ids: restoredCardIds });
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
