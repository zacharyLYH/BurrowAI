import { TITLE_MAX, type Origin, type Size, type Viewport } from "@burrowai/types";

export const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isString = (value: unknown) => typeof value === "string";

// Request JSON is untrusted: check the one shape the agent reads, so a bad client
// gets a 400 instead of a crash in the handler.
export const isOrigin = (value: unknown): value is Origin =>
  isRecord(value) &&
  isString(value.question) &&
  (value.selectedText === undefined || isString(value.selectedText)) &&
  (value.preset === undefined ||
    (isRecord(value.preset) && isString(value.preset.label) && isString(value.preset.instruction)));

// One title rule for burrows and cards: trimmed, 1–TITLE_MAX characters.
export const validTitle = (title: string) => title.length >= 1 && title.length <= TITLE_MAX;
export const TITLE_ERROR = `Title must be 1–${TITLE_MAX} characters`;

export const isCoords = (value: unknown): value is { x: number; y: number } => {
  if (typeof value !== "object" || value === null) return false;
  const { x, y } = value as { x?: unknown; y?: unknown };
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y);
};

// A card size: both sides positive, so a resize can never collapse a card.
export const isSize = (value: unknown): value is Size => {
  if (typeof value !== "object" || value === null) return false;
  const { width, height } = value as { width?: unknown; height?: unknown };
  return (
    typeof width === "number" &&
    typeof height === "number" &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
  );
};

export const isViewport = (value: unknown): value is Viewport =>
  isCoords(value) && Number.isFinite((value as Viewport).zoom);
