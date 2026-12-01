import type { Event, Meta, Origin, Source } from "./types.ts";

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

export function parseEvent(raw: unknown): Event {
  if (!isObj(raw) || typeof raw.type !== "string" || typeof raw.nodeId !== "string") {
    throw new Error("bad event");
  }
  const { type } = raw;
  if (type === "node.pending") return raw as Event;
  if (type === "node.token" && typeof raw.text === "string") return raw as Event;
  if (type === "node.gap.token" && typeof raw.text === "string") return raw as Event;
  if (type === "node.progress" && typeof raw.line === "string") return raw as Event;
  if (type === "node.done" || type === "node.error") {
    if (!isObj(raw.node) || typeof raw.node.id !== "string") throw new Error(`bad ${type}`);
    return raw as Event;
  }
  if (type === "node.meta") {
    const { title, sources, followups, attachments } = raw;
    if (
      typeof title !== "string" ||
      !Array.isArray(sources) ||
      !Array.isArray(followups) ||
      !Array.isArray(attachments)
    ) {
      throw new Error("bad meta");
    }
    return raw as Event;
  }
  throw new Error(`bad event type: ${type}`);
}

const HEADER = /^(TITLE|SOURCES|FOLLOWUPS):\s?(.*)$/;

const splitList = (value: string) =>
  value
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);

const parseSources = (value: string): Source[] =>
  splitList(value).map((item) => {
    const [title, url = ""] = item.split(" — ");
    return { title: title.trim(), url: url.trim() };
  });

// Last ask segment that is not selected-text boilerplate, cut for a card title.
export const titleFromAsk = (ask: string) =>
  (
    ask
      .split("\n\n")
      .filter((part) => !part.startsWith("Selected text: "))
      .at(-1) ?? ""
  )
    .trim()
    .slice(0, 60);

// One title rule for both sides of the wire: what the card shows is what gets saved.
export const titleFromOrigin = (origin: Origin) =>
  titleFromAsk(origin.question) || origin.preset?.label || "New branch";

// One prompt builder: the client stores the origin, the server derives the ask.
export function buildAsk(origin: Origin) {
  return [
    origin.preset?.instruction,
    origin.question.trim(),
    origin.selectedText ? `Selected text: ${origin.selectedText}` : undefined,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function parseHeader(text: string): { meta: Meta; body: string } {
  const lines = text.split("\n");
  const meta: Meta = { title: "", sources: [], followups: [], attachments: [] };
  let i = 0;
  for (; i < lines.length; i++) {
    const match = lines[i].match(HEADER);
    if (!match) break;
    const [, key, value] = match;
    if (key === "TITLE") meta.title = value.trim();
    if (key === "SOURCES") meta.sources = parseSources(value);
    if (key === "FOLLOWUPS") meta.followups = splitList(value);
  }
  return { meta, body: lines.slice(i).join("\n") };
}
