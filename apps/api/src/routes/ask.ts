import { randomUUID } from "node:crypto";
import type { Context } from "hono";
import {
  MAX_UPLOAD_FILES,
  NODE_STEP,
  titleFromOrigin,
  type Coords,
  type Node,
} from "@burrowai/types";
import { uploadAsset, uploadProblem, type UploadFile } from "../assets.ts";
import type { AuthEnv } from "../auth.ts";
import { getBurrow, getNode, hasRoot, putNode } from "../db.ts";
import { startRun } from "../runs.ts";
import { relay } from "../stream.ts";
import { parseAsk, trimmedText, type AskBody } from "../validation.ts";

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

// A new card appends after the rightmost card on the parent's row, never on top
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

type AskTarget = {
  existingCard: Node | null;
  parentId: string | null;
  parentCard: Node | null;
  burrowId: string;
  burrowView: NonNullable<ReturnType<typeof getBurrow>>;
};

// Every ownership check the ask needs, before a row is touched. A retry reuses
// its stored parent; a new ask inherits the parent's burrow when it omits one.
const resolveAskTarget = (
  userId: string,
  request: AskBody,
): { target: AskTarget } | { error: string; status: 400 | 404 | 409 } => {
  const existingCard = request.nodeId ? getNode(userId, request.nodeId) : null;
  if (request.nodeId && !existingCard) return { error: "node not found", status: 404 };

  const parentId = existingCard ? existingCard.parentId : (request.parentId ?? null);
  const parentCard = parentId ? getNode(userId, parentId) : null;
  if (parentId && !parentCard) return { error: "parent not found", status: 404 };

  const burrowId = existingCard?.burrowId ?? parentCard?.burrowId ?? request.burrowId;
  if (!burrowId) return { error: "burrow required", status: 400 };
  // A card cannot follow a parent from another burrow; the mismatch is a stale
  // client, not a request to move the row.
  if (request.burrowId && request.burrowId !== burrowId) {
    return { error: "parent is in another burrow", status: 409 };
  }

  const burrowView = getBurrow(userId, burrowId);
  if (!burrowView) return { error: "burrow not found", status: 404 };
  // The root slot is taken even by a soft-deleted root; a new burrow is the way
  // to start a new tree.
  if (!existingCard && !parentId && hasRoot(userId, burrowId)) {
    return { error: "burrow already has a root", status: 409 };
  }
  return { target: { existingCard, parentId, parentCard, burrowId, burrowView } };
};

// The row lands before uploads because asset rows reference the node. A failed
// upload still leaves the ask usable; only successful files become attachments.
const attachUploads = async (userId: string, card: Node, files: UploadFile[]) => {
  const storedAssets = await Promise.all(files.map((file) => uploadAsset(card.id, file)));
  card.attachments = [
    ...card.attachments,
    ...storedAssets.flatMap((assetResult) => (assetResult.ok ? [assetResult.asset.url] : [])),
  ];
  putNode(userId, card);
};

export async function ask(c: Context<AuthEnv>) {
  const userId = c.get("userId");
  const { body: rawAskBody, files } = await readAskRequest(c);
  if (files.length > MAX_UPLOAD_FILES) {
    return c.json({ error: `Attach at most ${MAX_UPLOAD_FILES} files.` }, 400);
  }

  const parsedAsk = parseAsk(rawAskBody);
  if ("error" in parsedAsk) return c.json({ error: parsedAsk.error }, 400);

  const resolution = resolveAskTarget(userId, parsedAsk.body);
  if ("error" in resolution) return c.json({ error: resolution.error }, resolution.status);
  const { existingCard, parentId, parentCard, burrowId, burrowView } = resolution.target;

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
    ...(existingCard?.pinned ? { pinned: true } : {}),
    status: "pending",
    error: "",
    position: existingCard?.position ?? nextCardPosition(burrowView.nodes, parentCard),
    createdAt: existingCard?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  };
  putNode(userId, newCard);
  if (files.length) await attachUploads(userId, newCard, files);

  return relay(
    c,
    userId,
    startRun(userId, c.get("email"), newCard, existingCard ? "retry" : "ask"),
    newCard.id,
  );
}
