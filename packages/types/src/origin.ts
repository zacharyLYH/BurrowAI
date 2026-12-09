import type { Origin } from "./types.ts";

// The last ask paragraph, cut for a card title.
export const titleFromAsk = (ask: string) =>
  (ask.split("\n\n").at(-1) ?? "").trim().slice(0, 60);

// One title rule for both sides of the wire: what the card shows is what gets saved.
export const titleFromOrigin = (origin: Origin) =>
  titleFromAsk(origin.question) || origin.preset?.label || "New branch";

// One label for logs: how a card was asked for, not what it contains.
export const originKind = (origin: Origin) =>
  origin.selectedText?.trim() ? "passage" : origin.preset ? "preset" : "question";
