import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { migrate } from "./migrate.ts";
import type { Attrs, Status } from "./trace-schema.ts";

export type StoredEvent = { name: string; at: number; attrs: Attrs };

export type TraceRecord = {
  traceId: string;
  parentTraceId: string | null;
  linkKind: "retry" | null;
  burrowId?: string;
  nodeId?: string;
  email?: string;
  trigger: string;
  name: string;
  status: Status;
  startedAt: number;
  schemaVersion: number;
  attrs: Attrs;
  events: StoredEvent[];
};

export type SpanRecord = {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: string;
  status: Status;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  schemaVersion: number;
  attrs: Attrs;
  events: StoredEvent[];
  error?: unknown;
};

let connection: DatabaseSync | null = null;
let warned = false;

const warn = (error: unknown) => {
  if (warned) return;
  warned = true;
  const reason = error instanceof Error ? error.message : String(error);
  process.stderr.write(`trace store unavailable: ${reason}\n`);
};

const dataDir = () => process.env.DATA_DIR ?? fileURLToPath(new URL("../../../data/", import.meta.url));

const databasePath = () => {
  const configured = process.env.TRACE_DB_PATH;
  if (!configured) return join(dataDir(), "burrowai.db");
  return resolve(configured);
};

const database = () => {
  if (connection) return connection;
  const file = databasePath();
  mkdirSync(dirname(file), { recursive: true });
  const next = new DatabaseSync(file);
  next.exec("PRAGMA journal_mode = WAL");
  next.exec("PRAGMA busy_timeout = 5000");
  next.exec("PRAGMA foreign_keys = ON");
  migrate(next);
  connection = next;
  return next;
};

const safe = <T>(operation: () => T, fallback: T): T => {
  try {
    return operation();
  } catch (error) {
    warn(error);
    return fallback;
  }
};

const json = (value: unknown) => JSON.stringify(value ?? null);

const detailLimit = Number(process.env.TRACE_DETAIL_MAX_BYTES ?? 131_072);

const errorJson = (error: unknown) => {
  if (error === undefined || error === null) return null;
  const source = error as {
    name?: unknown;
    message?: unknown;
    status?: unknown;
    finishReason?: unknown;
    diagnostics?: unknown;
  };
  const detail = json({
    ...(typeof source?.name === "string" ? { name: source.name } : {}),
    message:
      typeof source?.message === "string"
        ? source.message
        : typeof error === "string"
          ? error
          : String(error),
    ...(typeof source?.status === "number" ? { status: source.status } : {}),
    ...(typeof source?.finishReason === "string" ? { finish: source.finishReason } : {}),
    ...(source?.diagnostics ? { diagnostics: source.diagnostics } : {}),
  });
  return detail.length <= detailLimit
    ? detail
    : json({ truncated: true, detail: detail.slice(0, detailLimit) });
};

const eventJson = (events: StoredEvent[]) => json(events);

export const latestTraceId = (nodeId: string) =>
  safe(() => {
    const row = database()
      .prepare(
        "SELECT trace_id FROM traces WHERE node_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1",
      )
      .get(nodeId) as { trace_id: string } | undefined;
    return row?.trace_id ?? null;
  }, null);

export const insertTrace = (record: TraceRecord) =>
  safe(() => {
    database()
      .prepare(
        `INSERT INTO traces
           (trace_id, parent_trace_id, link_kind, burrow_id, node_id, email, trigger, name,
            status, started_at, schema_version, attrs_json, events_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.traceId,
        record.parentTraceId,
        record.linkKind,
        record.burrowId ?? null,
        record.nodeId ?? null,
        record.email ?? null,
        record.trigger,
        record.name,
        record.status,
        record.startedAt,
        record.schemaVersion,
        json(record.attrs),
        eventJson(record.events),
      );
  }, undefined);

export const closeTrace = (record: {
  traceId: string;
  status: Status;
  endedAt: number;
  durationMs: number;
  attrs: Attrs;
  events: StoredEvent[];
  error?: unknown;
}) =>
  safe(() => {
    database()
      .prepare(
        `UPDATE traces SET status = ?, ended_at = ?, duration_ms = ?,
           attrs_json = ?, events_json = ?, error_json = ?
         WHERE trace_id = ?`,
      )
      .run(
        record.status,
        record.endedAt,
        record.durationMs,
        json(record.attrs),
        eventJson(record.events),
        errorJson(record.error),
        record.traceId,
      );
  }, undefined);

export const insertSpan = (record: SpanRecord) =>
  safe(() => {
    database()
      .prepare(
        `INSERT INTO spans
           (trace_id, span_id, parent_span_id, name, kind, status, started_at, ended_at,
            duration_ms, schema_version, attrs_json, events_json, error_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.traceId,
        record.spanId,
        record.parentSpanId,
        record.name,
        record.kind,
        record.status,
        record.startedAt,
        record.endedAt,
        record.durationMs,
        record.schemaVersion,
        json(record.attrs),
        eventJson(record.events),
        errorJson(record.error),
      );
  }, undefined);

export const sweepInterrupted = (before: number) =>
  safe(() => {
    const now = Date.now();
    return Number(
      database()
        .prepare(
          `UPDATE traces SET status = 'interrupted', ended_at = ?, duration_ms = ? - started_at
           WHERE status = 'running' AND started_at < ?`,
        )
        .run(now, now, before).changes,
    );
  }, 0);

export const purgeTraces = (successBefore: number, failureBefore: number) =>
  safe(() => {
    const db = database();
    const deletedFailure = Number(
      db
        .prepare(
          `DELETE FROM traces
           WHERE status IN ('error', 'timeout', 'cancelled', 'interrupted') AND started_at < ?`,
        )
        .run(failureBefore).changes,
    );
    const deletedSuccess = Number(
      db.prepare("DELETE FROM traces WHERE status = 'ok' AND started_at < ?").run(successBefore)
        .changes,
    );
    const oldest = db.prepare("SELECT min(started_at) AS at FROM traces").get() as {
      at: number | null;
    };
    return { deletedSuccess, deletedFailure, oldestKept: oldest.at };
  }, { deletedSuccess: 0, deletedFailure: 0, oldestKept: null });

// Test seam: the next write reconnects, so a temp database can be selected.
export function resetTraceStore() {
  connection?.close();
  connection = null;
  warned = false;
}
