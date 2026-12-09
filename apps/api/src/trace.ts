import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import {
  TRACE_SCHEMA_VERSION,
  type Attrs,
  type EventAttrs,
  type EventName,
  type Status,
  type TraceName,
  type TraceTrigger,
} from "./trace-schema.ts";
import {
  closeTrace,
  insertSpan,
  insertTrace,
  latestTraceId,
  purgeTraces,
  sweepInterrupted,
  type StoredEvent,
} from "./trace-store.ts";

export type TraceMeta = {
  name: TraceName;
  trigger: TraceTrigger;
  email?: string;
  burrowId?: string;
  nodeId?: string;
  attrs?: Attrs;
};

type Span = {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: string;
  startedAt: number;
  endedAt?: number;
  status: Status;
  attrs: Attrs;
  events: StoredEvent[];
  error?: unknown;
  ended?: boolean;
};

export type SpanHandle = {
  set(attrs: Attrs): void;
  event<E extends EventName>(name: E, attrs: EventAttrs[E]): void;
  traced<T>(
    name: string,
    attrs: Attrs,
    fn: () => Promise<T>,
    describe?: (value: T) => Attrs,
  ): Promise<T>;
  end(status?: "ok" | "cancelled" | "timeout"): void;
  fail(error: unknown): void;
};

export type Trace = SpanHandle & {
  finish(status: "ok" | "error" | "cancelled" | "timeout", error?: unknown): void;
};

const enabled = () => process.env.TRACE_ENABLED !== "0";
const stdout = () => process.env.TRACE_STDOUT !== "0";
const als = new AsyncLocalStorage<Span>();
const hex = (bytes: number) => randomBytes(bytes).toString("hex");

const statusOf = (error: unknown): Status => {
  const reason =
    typeof error === "string" ? error : (error as { name?: unknown } | undefined)?.name;
  if (reason === "cancel" || reason === "AbortError") return "cancelled";
  if (reason === "timeout" || reason === "TimeoutError" || reason === "ProviderTimeoutError") {
    return "timeout";
  }
  return "error";
};

const kindOf = (name: string) => {
  const [head, tail] = name.split(".");
  return head === "graph" && ["check", "review", "bounce", "deliver", "fail"].includes(tail)
    ? tail
    : head;
};

const close = (span: Span, status: Status, error?: unknown) => {
  if (span.ended) return;
  span.ended = true;
  span.status = status;
  span.endedAt = Date.now();
  if (error !== undefined) span.error = error;
  if (stdout()) {
    console.log(
      `${span.kind} ${span.name} ${span.status} ${span.endedAt - span.startedAt}ms trace=${span.traceId} span=${span.spanId}`,
    );
  }
  if (span.parentSpanId === null) {
    closeTrace({
      traceId: span.traceId,
      status: span.status,
      endedAt: span.endedAt,
      durationMs: span.endedAt - span.startedAt,
      attrs: span.attrs,
      events: span.events,
      error: span.error,
    });
    return;
  }
  insertSpan({
    traceId: span.traceId,
    spanId: span.spanId,
    parentSpanId: span.parentSpanId,
    name: span.name,
    kind: span.kind,
    status: span.status,
    startedAt: span.startedAt,
    endedAt: span.endedAt,
    durationMs: span.endedAt - span.startedAt,
    schemaVersion: TRACE_SCHEMA_VERSION,
    attrs: span.attrs,
    events: span.events,
    error: span.error,
  });
};

const childOf = (parent: Span, name: string, attrs: Attrs): Span => ({
  traceId: parent.traceId,
  spanId: hex(8),
  parentSpanId: parent.spanId,
  name,
  kind: kindOf(name),
  startedAt: Date.now(),
  status: "ok",
  attrs: { ...attrs },
  events: [],
});

const tracedFrom = async <T>(
  parent: Span,
  name: string,
  attrs: Attrs,
  fn: () => Promise<T>,
  describe?: (value: T) => Attrs,
): Promise<T> => {
  const span = childOf(parent, name, attrs);
  try {
    const value = await als.run(span, fn);
    Object.assign(span.attrs, describe?.(value) ?? {});
    close(span, "ok");
    return value;
  } catch (error) {
    close(span, statusOf(error), error);
    throw error;
  }
};

const handleOf = (span: Span): Trace => ({
  set: (attrs) => {
    if (!span.ended) Object.assign(span.attrs, attrs);
  },
  event: (name, attrs) => {
    if (!span.ended) span.events.push({ name, at: Date.now(), attrs: attrs as Attrs });
  },
  traced: (name, attrs, fn, describe) => tracedFrom(span, name, attrs, fn, describe),
  end: (status = "ok") => close(span, status),
  fail: (error) => close(span, statusOf(error), error),
  finish: (status, error) => {
    span.status = status;
    if (error !== undefined) span.error = error;
  },
});

const noopHandle: SpanHandle = {
  set: () => {},
  event: () => {},
  traced: (_name, _attrs, fn) => fn(),
  end: () => {},
  fail: () => {},
};

const noop: Trace = { ...noopHandle, finish: () => {} };

const run = async <T>(meta: TraceMeta, fn: (run: Trace) => Promise<T>): Promise<T> => {
  if (!enabled()) return fn(noop);
  const startedAt = Date.now();
  const traceId = hex(16);
  const parentTraceId =
    meta.trigger === "retry" && meta.nodeId ? latestTraceId(meta.nodeId) : null;
  const span: Span = {
    traceId,
    spanId: traceId,
    parentSpanId: null,
    name: meta.name,
    kind: "run",
    startedAt,
    status: "running",
    attrs: { ...meta.attrs },
    events: [],
  };
  insertTrace({
    traceId,
    parentTraceId,
    linkKind: parentTraceId ? "retry" : null,
    burrowId: meta.burrowId,
    nodeId: meta.nodeId,
    email: meta.email,
    trigger: meta.trigger,
    name: meta.name,
    status: "running",
    startedAt,
    schemaVersion: TRACE_SCHEMA_VERSION,
    attrs: span.attrs,
    events: span.events,
  });
  // A handle may settle the root early; otherwise the outcome decides.
  const settle = (status: Status, cause?: unknown) =>
    close(span, span.status === "running" ? status : span.status, span.error ?? cause);
  try {
    const value = await als.run(span, () => fn(handleOf(span)));
    settle("ok");
    return value;
  } catch (error) {
    settle(statusOf(error), error);
    throw error;
  }
};

const current = () => als.getStore();

const traced = <T>(
  name: string,
  attrs: Attrs,
  fn: () => Promise<T>,
  describe?: (value: T) => Attrs,
): Promise<T> => {
  const parent = current();
  return parent ? tracedFrom(parent, name, attrs, fn, describe) : fn();
};

const span = (name: string, attrs: Attrs): SpanHandle => {
  const parent = current();
  return parent ? handleOf(childOf(parent, name, attrs)) : noopHandle;
};

const event = <E extends EventName>(name: E, attrs: EventAttrs[E]) => {
  const parent = current();
  if (parent && !parent.ended) {
    parent.events.push({ name, at: Date.now(), attrs: attrs as Attrs });
  }
};

export const trace = {
  run,
  traced,
  span,
  event,
  current: (): Trace => {
    const parent = current();
    return parent ? handleOf(parent) : noop;
  },
};

export function startTraceMaintenance() {
  if (!enabled()) return;
  const successDays = Number(process.env.TRACE_SUCCESS_RETENTION_DAYS ?? 7);
  const failureDays = Number(process.env.TRACE_FAILURE_RETENTION_DAYS ?? 30);
  const interval = Number(process.env.TRACE_PURGE_INTERVAL_MS ?? 21_600_000);
  const grace = Number(
    process.env.TRACE_GRACE_MS ?? Number(process.env.RUN_TIMEOUT_MS ?? 1_800_000) + 3_600_000,
  );
  const sweep = () => {
    const now = Date.now();
    const interrupted = sweepInterrupted(now - grace);
    void run({ name: "maintenance.purge", trigger: "purge" }, async (maintenance) => {
      const counts = purgeTraces(
        now - successDays * 86_400_000,
        now - failureDays * 86_400_000,
      );
      maintenance.set({ ...counts, interrupted });
      maintenance.finish("ok");
    });
  };
  sweep();
  setInterval(sweep, interval).unref();
}
