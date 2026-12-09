import type { Event } from "./types.ts";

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

const eventFrom = (frame: string): Event | null => {
  const line = frame.split("\n").find((item) => item.startsWith("data: "));
  return line ? parseEvent(JSON.parse(line.slice(6))) : null;
};

export const parseEvents = (text: string): Event[] =>
  text.split("\n\n").flatMap((frame) => {
    const event = eventFrom(frame);
    return event ? [event] : [];
  });

// Reads one SSE response frame by frame, so callers can act mid-run.
export async function readEventStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: Event) => void | Promise<void>,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        const event = eventFrom(frame);
        if (event) await onEvent(event);
      }
    }
  } finally {
    reader.releaseLock();
  }
}
