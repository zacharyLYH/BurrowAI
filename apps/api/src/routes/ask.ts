import { randomUUID } from "node:crypto";
import type { Context } from "hono";
import {
  MAX_UPLOAD_FILES,
  NODE_STEP,
  originKind,
  titleFromOrigin,
  type Coords,
  type Node,
} from "@burrowai/types";
import { uploadAsset, uploadProblem, type UploadFile } from "../assets.ts";
import type { AuthEnv } from "../auth.ts";
import { getBurrow, getNode, hasRoot, putNode } from "../db.ts";
import { startRun } from "../runs.ts";
import { log } from "../log.ts";
import { relay } from "../stream.ts";
import { parseAsk, text } from "../validation.ts";

type AskInput = { body: unknown; files: UploadFile[] };

const fileOf = (value: unknown): File | null =>
  typeof value === "object" && value !== null && "arrayBuffer" in value ? (value as File) : null;

// A JSON ask is unchanged; an ask with attachments is multipart, with the
// original body JSON in `payload` and the files as `files`.
async function readAsk(c: Context<AuthEnv>): Promise<AskInput> {
  if (!c.req.header("content-type")?.includes("multipart/form-data")) {
    return { body: await c.req.json<unknown>().catch(() => ({})), files: [] };
  }
  // `all` keeps every repeated `files` part; the default parser keeps only the last.
  const form = await c.req.parseBody({ all: true });
  // Hono types both shapes even with `all`, so accept the single and array forms.
  const payload = Array.isArray(form.payload) ? form.payload[0] : form.payload;
  let body: unknown = {};
  try {
    body = typeof payload === "string" ? JSON.parse(payload) : {};
  } catch {
    // An unusable payload fails later as a missing origin.
  }
  const raw = form.files === undefined ? [] : Array.isArray(form.files) ? form.files : [form.files];
  const uploads = raw.map(fileOf).filter((file): file is File => file !== null);
  const files = await Promise.all(
    uploads.map(async (file) => ({
      name: file.name,
      mime: file.type.split(";")[0].trim().toLowerCase(),
      bytes: Buffer.from(await file.arrayBuffer()),
    })),
  );
  return { body, files };
}

// New cards append after the rightmost card on the parent's row, never on top
// of a sibling; the client centers the result.
const nextPosition = (nodes: Node[], parent: Node | null): Coords => {
  const y = parent?.position.y ?? 0;
  const right = nodes.reduce(
    (at, node) => (Math.abs(node.position.y - y) < 1 ? Math.max(at, node.position.x) : at),
    parent?.position.x ?? 0,
  );
  return { x: right + NODE_STEP, y };
};

export async function ask(c: Context<AuthEnv>) {
  const userId = c.get("userId");
  const { body: raw, files } = await readAsk(c);
  if (files.length > MAX_UPLOAD_FILES) {
    return c.json({ error: `Attach at most ${MAX_UPLOAD_FILES} files.` }, 400);
  }

  const parsed = parseAsk(raw);
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  const { nodeId, parentId: requestedParent, burrowId: requestedBurrow } = parsed.body;

  const existing = nodeId ? getNode(userId, nodeId) : null;
  if (nodeId && !existing) return c.json({ error: "node not found" }, 404);

  // Retry reuses the stored parent; only a new ask picks one.
  const parentId = existing ? existing.parentId : (requestedParent ?? null);
  const parent = parentId ? getNode(userId, parentId) : null;
  if (parentId && !parent) return c.json({ error: "parent not found" }, 404);

  // A root ask must name its burrow (parseAsk enforces it). Children inherit the
  // parent's burrow when the client omits it.
  const burrowId = existing?.burrowId ?? parent?.burrowId ?? requestedBurrow;
  if (!burrowId) return c.json({ error: "burrow required" }, 400);
  // A card cannot follow a parent from another burrow; the mismatch is a stale
  // client, not a request to move the row.
  if (requestedBurrow && requestedBurrow !== burrowId) {
    return c.json({ error: "parent is in another burrow" }, 409);
  }
  // A root ask targets the selected burrow; ownership is checked before write.
  const view = getBurrow(userId, burrowId);
  if (!view) return c.json({ error: "burrow not found" }, 404);
  // The root slot is taken even by a soft-deleted root; a new burrow is the way
  // to start a new tree.
  if (!existing && !parentId && hasRoot(userId, burrowId)) {
    return c.json({ error: "burrow already has a root" }, 409);
  }

  // A new ask supplies the origin; a retry keeps the one already on the row.
  const origin = existing?.origin ?? parsed.body.origin;
  if (!origin) return c.json({ error: "origin required" }, 400);
  const requested = text(parsed.body.prediction);
  const prediction = existing?.prediction ?? (requested || undefined);
  const id = existing?.id ?? randomUUID();

  // Validate every file before storing any, so a rejected upload saves nothing.
  const problem = files.map(uploadProblem).find((reason) => reason !== null);
  if (problem) return c.json({ error: problem }, 400);

  log(existing ? "ask.retry" : "ask.new", {
    email: c.get("email"),
    burrow: burrowId,
    node: id,
    parent: parentId ?? "root",
    kind: originKind(origin),
    prediction: Boolean(prediction),
    files: files.length,
  });

  const node: Node = {
    id,
    burrowId,
    parentId,
    title: titleFromOrigin(origin),
    markdown: "",
    origin,
    sources: [],
    followups: [],
    attachments: existing?.attachments ?? [],
    ...(prediction ? { prediction } : {}),
    status: "pending",
    error: "",
    position: existing?.position ?? nextPosition(view.nodes, parent),
    createdAt: existing?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  };
  // The asset rows reference the node, so the row lands first; uploads then
  // extend the same node before its pending event is broadcast.
  putNode(userId, node);
  if (files.length) {
    const stored = await Promise.all(files.map((file) => uploadAsset(id, file)));
    const urls = stored.flatMap((result) => (result.ok ? [result.asset.url] : []));
    node.attachments = [...node.attachments, ...urls];
    putNode(userId, node);
  }

  return relay(c, userId, startRun(userId, c.get("email"), node), node.id);
}
