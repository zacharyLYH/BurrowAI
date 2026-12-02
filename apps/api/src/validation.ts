import type { Size, Viewport } from "@burrowai/types";

export const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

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
