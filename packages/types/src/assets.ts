import type { AssetKind } from "./types.ts";

// Shared caps: the picker and the server enforce the same numbers.
export const MAX_UPLOAD_FILES = 6;
export const MAX_ASSET_BYTES = 8 * 1024 * 1024;

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "tiff"]);

const MIME_EXTENSIONS: Record<string, string> = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
  "image/tiff": "tiff",
};

// Uploads live behind our route; the extension keeps kind detection URL-based.
export const uploadAssetUrl = (nodeId: string, id: string, mime: string, name: string) => {
  const extension = MIME_EXTENSIONS[mime] ?? "bin";
  return `/api/nodes/${nodeId}/assets/${id}.${extension}?name=${encodeURIComponent(name)}`;
};

// A stored upload already points at our route; a download points at its source.
export const isUploadAssetUrl = (url: string) => url.startsWith("/api/nodes/") && url.includes("/assets/");

export const assetDisplayName = (url: string) => {
  if (isUploadAssetUrl(url)) {
    return new URL(url, "http://local").searchParams.get("name") || url;
  }
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? url);
  } catch {
    return url;
  }
};

// One URL the card uses for the image preview and the click-to-open link.
export function assetHref(nodeId: string, url: string, thumb = false) {
  if (isUploadAssetUrl(url)) {
    return thumb ? `${url}${url.includes("?") ? "&" : "?"}thumb=1` : url;
  }
  const query = `url=${encodeURIComponent(url)}${thumb ? "&thumb=1" : ""}`;
  return `/api/nodes/${nodeId}/assets?${query}`;
}

// One routing rule for the agent tool, the API and the card chips.
export function assetKindFromUrl(url: string): AssetKind | null {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    path = url.split(/[?#]/)[0];
  }
  const extension = path.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (!extension) return null;
  if (extension === "pdf") return "pdf";
  return IMAGE_EXTENSIONS.has(extension) ? "image" : null;
}

// http and https variants of the same file share one row; localhost keeps http.
export function normalizeAssetUrl(raw: string) {
  const url = new URL(raw.trim());
  url.hash = "";
  url.hostname = url.hostname.toLowerCase();
  if (url.protocol === "http:" && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname)) {
    url.protocol = "https:";
  }
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  url.searchParams.sort();
  return url.href;
}

const startsWith = (bytes: Uint8Array, text: string) =>
  new TextDecoder().decode(bytes.slice(0, text.length)) === text;

// Magic bytes are the authority; the content-type must agree with them.
export function detectAssetKind(bytes: Uint8Array): AssetKind | null {
  if (startsWith(bytes, "%PDF-")) return "pdf";
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image";
  if (startsWith(bytes, "GIF87a") || startsWith(bytes, "GIF89a")) return "image";
  if (startsWith(bytes, "RIFF") && startsWith(bytes.slice(8), "WEBP")) return "image";
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return "image";
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
    (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)
  ) {
    return "image";
  }
  const head = new TextDecoder().decode(bytes.slice(0, 512)).trimStart().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) {
    return "image";
  }
  return null;
}
