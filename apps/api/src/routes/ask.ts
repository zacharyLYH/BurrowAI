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
import { parseAsk, trimmedText } from "../validation.ts";

type AskRequestData = { body: unknown; files: UploadFile[] };

const asUploadFile = (formPart: unknown): File | null =>
  typeof formPart === "object" && formPart !== null && "arrayBuffer" in formPart
    ? (formPart as File)
    : null;

// A JSON ask is unchanged; an ask with attachments is multipart, with the
// original body JSON in `payload` and the files as `files`.
async function readAskRequest(c: Context<AuthEnv>): Promise<AskRequestData> {
  if (!c.req.header("content-type")?.includes("multipart/form-data")) {
    return { body: await c.req.json<unknown>().catch(() => ({})), files: [] };
  }
  // `all` keeps every repeated `files` part; the default parser keeps only the last.
  const multipartForm = await c.req.parseBody({ all: true });
  // Hono types both shapes even with `all`, so accept the single and array forms.
  const rawPayload = Array.isArray(multipartForm.payload)
    ? multipartForm.payload[0]
    : multipartForm.payload;
  let askBody: unknown = {};
  try {
    askBody = typeof rawPayload === "string" ? JSON.parse(rawPayload) : {};
  } catch {
    // An unusable payload fails later as a missing origin.
  }
  const fileParts =
    multipartForm.files === undefined
      ? []
      : Array.isArray(multipartForm.files)
        ? multipartForm.files
        : [multipartForm.files];
  const uploadedFiles = fileParts
    .map(asUploadFile)
    .filter((uploadedFile): uploadedFile is File => uploadedFile !== null);
  const files = await Promise.all(
    uploadedFiles.map(async (uploadedFile) => ({
      name: uploadedFile.name,
      mime: uploadedFile.type.split(";")[0].trim().toLowerCase(),
      bytes: Buffer.from(await uploadedFile.arrayBuffer()),
    })),
  );
  return { body: askBody, files };
}

// New cards append after the rightmost card on the parent's row, never on top
// of a sibling; the client centers the result.
const nextCardPosition = (burrowCards: Node[], parentCard: Node | null): Coords => {
  const rowY = parentCard?.position.y ?? 0;
  const rightmostX = burrowCards.reduce(
    (widestX, siblingCard) =>
      Math.abs(siblingCard.position.y - rowY) < 1
        ? Math.max(widestX, siblingCard.position.x)
        : widestX,
    parentCard?.position.x ?? 0,
  );
  return { x: rightmostX + NODE_STEP, y: rowY };
};

export async function ask(c: Context<AuthEnv>) {
  const userId = c.get("userId");
  const { body: rawAskBody, files } = await readAskRequest(c);
  if (files.length > MAX_UPLOAD_FILES) {
    return c.json({ error: `Attach at most ${MAX_UPLOAD_FILES} files.` }, 400);
  }

  const parsedAsk = parseAsk(rawAskBody);
  if ("error" in parsedAsk) return c.json({ error: parsedAsk.error }, 400);
  const {
    nodeId,
    parentId: requestedParent,
    burrowId: requestedBurrow,
  } = parsedAsk.body;

  const existingCard = nodeId ? getNode(userId, nodeId) : null;
  if (nodeId && !existingCard) return c.json({ error: "node not found" }, 404);

  // Retry reuses the stored parent; only a new ask picks one.
  const parentId = existingCard ? existingCard.parentId : (requestedParent ?? null);
  const parentCard = parentId ? getNode(userId, parentId) : null;
  if (parentId && !parentCard) return c.json({ error: "parent not found" }, 404);

  // A root ask must name its burrow (parseAsk enforces it). Children inherit the
  // parent's burrow when the client omits it.
  const burrowId = existingCard?.burrowId ?? parentCard?.burrowId ?? requestedBurrow;
  if (!burrowId) return c.json({ error: "burrow required" }, 400);
  // A card cannot follow a parent from another burrow; the mismatch is a stale
  // client, not a request to move the row.
  if (requestedBurrow && requestedBurrow !== burrowId) {
    return c.json({ error: "parent is in another burrow" }, 409);
  }
  // A root ask targets the selected burrow; ownership is checked before write.
  const burrowView = getBurrow(userId, burrowId);
  if (!burrowView) return c.json({ error: "burrow not found" }, 404);
  // The root slot is taken even by a soft-deleted root; a new burrow is the way
  // to start a new tree.
  if (!existingCard && !parentId && hasRoot(userId, burrowId)) {
    return c.json({ error: "burrow already has a root" }, 409);
  }

  // A new ask supplies the origin; a retry keeps the one already on the row.
  const origin = existingCard?.origin ?? parsedAsk.body.origin;
  if (!origin) return c.json({ error: "origin required" }, 400);
  const requestedPrediction = trimmedText(parsedAsk.body.prediction);
  const prediction = existingCard?.prediction ?? (requestedPrediction || undefined);
  const cardId = existingCard?.id ?? randomUUID();

  // Validate every file before storing any, so a rejected upload saves nothing.
  const rejectedUploadReason = files
    .map(uploadProblem)
    .find((rejectionReason) => rejectionReason !== null);
  if (rejectedUploadReason) return c.json({ error: rejectedUploadReason }, 400);

  log(existingCard ? "ask.retry" : "ask.new", {
    email: c.get("email"),
    burrow: burrowId,
    node: cardId,
    parent: parentId ?? "root",
    kind: originKind(origin),
    prediction: Boolean(prediction),
    files: files.length,
  });

  const newCard: Node = {
    id: cardId,
    burrowId,
    parentId,
    title: titleFromOrigin(origin),
    markdown: "",
    origin,
    sources: [],
    followups: [],
    attachments: existingCard?.attachments ?? [],
    ...(prediction ? { prediction } : {}),
    status: "pending",
    error: "",
    position:
      existingCard?.position ?? nextCardPosition(burrowView.nodes, parentCard),
    createdAt: existingCard?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  };
  // The asset rows reference the node, so the row lands first; uploads then
  // extend the same node before its pending event is broadcast.
  putNode(userId, newCard);
  if (files.length) {
    const storedAssets = await Promise.all(
      files.map((file) => uploadAsset(cardId, file)),
    );
    const attachmentUrls = storedAssets.flatMap((assetResult) =>
      assetResult.ok ? [assetResult.asset.url] : [],
    );
    newCard.attachments = [...newCard.attachments, ...attachmentUrls];
    putNode(userId, newCard);
  }

  return relay(c, userId, startRun(userId, c.get("email"), newCard), newCard.id);
}
