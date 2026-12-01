import { randomUUID } from "node:crypto";
import sharp from "sharp";
import {
  detectAssetKind,
  MAX_ASSET_BYTES,
  normalizeAssetUrl,
  uploadAssetUrl,
} from "../../../packages/types/src/assets.ts";
import type { AssetKind, NodeAsset } from "../../../packages/types/src/types.ts";
import { findAsset, insertAsset, type StoredAsset } from "./db.ts";

const MAX_BYTES = Number(process.env.ASSET_MAX_BYTES ?? MAX_ASSET_BYTES);
const TIMEOUT_MS = Number(process.env.ASSET_TIMEOUT_MS ?? 10_000);
const THUMB_SIZE = 96;

export type AssetResult =
  | { ok: true; asset: NodeAsset }
  | { ok: false; fallback: boolean; reason: string };

export type UploadFile = { name: string; mime: string; bytes: Buffer };

const agrees = (mime: string, kind: AssetKind) =>
  kind === "pdf" ? mime === "application/pdf" || mime === "application/x-pdf" : mime.startsWith("image/");

// One admission rule for downloads and uploads: size, magic bytes, mime.
type Verified = { kind: AssetKind } | { problem: string };

const verify = (bytes: Buffer, mime: string): Verified => {
  if (bytes.length > MAX_BYTES) return { problem: "The file is too large." };
  const kind = detectAssetKind(bytes);
  return kind && agrees(mime, kind)
    ? { kind }
    : { problem: "Only verified images and PDFs can be attached." };
};

const dispositionName = (header: string | null) => {
  const encoded = header?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      // Fall through to the plain filename.
    }
  }
  return header?.match(/filename="?([^";]+)"?/i)?.[1]?.trim();
};

const nameFromUrl = (url: string) => {
  const parsed = new URL(url);
  const segment = parsed.pathname.split("/").filter(Boolean).at(-1);
  return segment ? decodeURIComponent(segment) : parsed.hostname;
};

const thumbnail = async (bytes: Buffer): Promise<string | null> => {
  try {
    const output = await sharp(bytes)
      .resize(THUMB_SIZE, THUMB_SIZE, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 60 })
      .toBuffer();
    return output.toString("base64");
  } catch {
    return null;
  }
};

// A missing content-length must not let a huge body through the cap.
const readCapped = async (response: Response, max: number) => {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, size);
};

const metadata = ({ dataBase64, thumbBase64, ...asset }: StoredAsset): NodeAsset => asset;

// One verify/store path: the source only changes where the bytes and url come from.
// `id` is passed in for uploads so the row id and the canonical url's key agree.
async function store(
  nodeId: string,
  url: string,
  name: string,
  mime: string,
  bytes: Buffer,
  id = randomUUID(),
): Promise<AssetResult> {
  const checked = verify(bytes, mime);
  if ("problem" in checked) return { ok: false, fallback: false, reason: checked.problem };
  const asset: StoredAsset = {
    id,
    nodeId,
    url,
    kind: checked.kind,
    mime,
    name: name.slice(0, 200),
    size: bytes.length,
    createdAt: Date.now(),
    dataBase64: bytes.toString("base64"),
    thumbBase64: checked.kind === "image" ? await thumbnail(bytes) : null,
  };
  insertAsset(asset);
  // A concurrent download may have won the unique race; read the stored row.
  return { ok: true, asset: metadata(findAsset(nodeId, url) ?? asset) };
}

export async function downloadAsset(
  nodeId: string,
  raw: string,
  signal?: AbortSignal,
): Promise<AssetResult> {
  let url: string;
  try {
    url = normalizeAssetUrl(raw);
  } catch {
    return { ok: false, fallback: true, reason: "The URL is invalid." };
  }

  const stored = findAsset(nodeId, url);
  if (stored) return { ok: true, asset: metadata(stored) };

  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let response: Response;
  try {
    response = await fetch(url, { signal: combined });
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ok: false, fallback: false, reason: "The download failed." };
  }

  if (!response.ok) {
    return { ok: false, fallback: false, reason: `The server returned HTTP ${response.status}.` };
  }
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > MAX_BYTES) {
    return { ok: false, fallback: false, reason: "The file is too large." };
  }

  let bytes: Buffer | null;
  try {
    bytes = await readCapped(response, MAX_BYTES);
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ok: false, fallback: false, reason: "The download failed." };
  }
  if (!bytes) {
    return { ok: false, fallback: false, reason: "The file is too large." };
  }

  const mime = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const name =
    dispositionName(response.headers.get("content-disposition")) ?? nameFromUrl(url);
  return store(nodeId, url, name, mime, bytes);
}

export function uploadProblem(file: UploadFile): string | null {
  const checked = verify(file.bytes, file.mime);
  return "problem" in checked ? checked.problem : null;
}

export function uploadAsset(nodeId: string, file: UploadFile): Promise<AssetResult> {
  // The canonical url is this node's asset endpoint, so uploads survive origin changes.
  // One id names the row and the url's trailing key; the serve route reads it back.
  const id = randomUUID();
  const url = uploadAssetUrl(nodeId, id, file.mime, file.name);
  return store(nodeId, url, file.name, file.mime, file.bytes, id);
}

export function assetManifest(assets: NodeAsset[]) {
  return assets
    .map((asset) => `${asset.url} · ${asset.kind} · ${asset.name} · ${asset.size} bytes`)
    .join("\n");
}
