export const TRACE_SCHEMA_VERSION = 1;

export type Attr = string | number | boolean | null | Attr[];
export type Attrs = Record<string, Attr | undefined>;

export type TraceName = "answer" | "recap" | "request" | "maintenance.purge";
export type TraceTrigger = "ask" | "retry" | "recap" | "request" | "purge";
export type Status = "running" | "ok" | "error" | "cancelled" | "timeout" | "interrupted";

export type EventAttrs = {
  "model.retry": { attempt: number; delayMs?: number; reason: string };
  "search.skipped": { reason: string; query?: string; url?: string };
  "research.round": { round: number; calls: number; failures: number; sources: number };
  "validate.errors": { errors: string[] };
  "align.failed": { error: string };
  "align.rejected": { errors: string[] };
  "align.ok": { before: number; after: number };
  "run.progress": { line: string };
  "run.save.failed": { error: string };
  "auth.code": { email: string };
  "auth.verify": { email: string; user: string };
  "burrow.create": { title: string };
  "burrow.delete": { burrow: string };
  "node.delete": { branch: number };
  "node.restore": { branch: number };
};

export type EventName = keyof EventAttrs;
