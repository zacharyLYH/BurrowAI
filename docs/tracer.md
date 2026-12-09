# Tracing and Audit Spec

Status: Implemented
Date: 2026-12-06
Scope: API telemetry, run diagnostics, audit, retention
Replaces: ad hoc `log()` / `step()` events for application behavior

## 1. Goal

One high-resolution, append-only trace system for every meaningful operation.

A support engineer should be able to take a `node_id`, `burrow_id`, `email`, or
`trace_id` and reconstruct:

- what ran,
- in what order,
- what it called,
- how long each step took,
- what was retried and why,
- what failed and with what response shape,
- what the static checks and the critic decided,
- what the user saw,
- whether a push was sent,
- whether a circuit breaker changed state.

The trace is the source of truth. There is no second structured logging system.

## 2. Decisions

- **No parallel structured logging.** Application events become spans or span
  events. A stdout sink may print closed spans for live Docker tailing, but that
  is a projection of the trace, not a second event API.
- **Email is stored, not redacted.** It is a primary identifier for support.
  Credentials (API keys, auth tokens, cookies, passwords) are never captured.
- **No CLI.** Read access is the tables plus a skill with prewritten queries.
- **No programmatic read API.** Application code must not read trace tables.
  `trace-store.ts` is write-only. Queries join `traces` and `spans` at read time.
- **Purger required.** Trace rows do not live forever.
- **Minimal business-logic tracing.** The library owns parent/child wiring,
  timing, error capture, serialization, storage, and retention. Business logic
  instruments boundaries, not internals.
- **No sampling in v1.** High resolution is the point. Retention is the control.
- **Full content is temporary, not the contract.** Hashes, lengths, usage,
  shape, and failure evidence stay the durable summary. `TRACE_CONVERSATIONS`
  can capture exact messages, replies, tool results, and reasoning for debugging.
- **No per-token rows.** Token pacing is an event/aggregate, not a span stream.
- **OTel-shaped, not OTel SDK.** Use 32-hex trace IDs, 16-hex span IDs, and
  span/event/status semantics. Do not add the OpenTelemetry SDK or a collector.

## 3. Non-goals

- Distributed tracing across services.
- OTLP export, Jaeger/Tempo, or a trace UI.
- A TypeScript read API or CLI.
- Business logic reading traces.
- Sampling.
- Permanent full-content tracing. Conversation capture is temporary and flag-gated.
- Redacting email.
- Per-token spans.
- Replacing the card's stored answer with trace data.

## 4. Query hierarchy

The logical hierarchy is:

```
email / burrow_id
  -> node_id
    -> trace_id (one run)
      -> span_id (one operation)
        -> child span_id
```

A trace is **per run**, not per burrow. A node can have many traces (original,
retry, retry again). A burrow can have many nodes. The read view exposes
`email`, `burrow_id`, and `node_id` on every row, so both of these work:

- by burrow: all telemetry for every node in that burrow,
- by node: all telemetry for that node across all runs and retries.

Storage keeps `email`, `burrow_id`, and `node_id` only on the trace root. Child
spans join to the root. This avoids repeating the same identifiers on every
span while keeping the view queryable.

## 5. Architecture

```
apps/api/src/trace.ts          public API, AsyncLocalStorage, span lifecycle,
                               stdout projection, retention and interrupted sweep
apps/api/src/trace-schema.ts   types, event map, schema version
apps/api/src/trace-store.ts    write-only SQLite: start, end, append, purge
```

Business logic imports `trace.ts` only. It never imports `trace-store.ts`, never
opens the trace tables, and never builds span IDs or timestamps.

The tracer is fail-open. A tracing error must never fail a run. If the store is
unavailable, the tracer writes a short line to stderr and drops the span.

## 6. Data model

SQLite, same database as the application. `PRAGMA foreign_keys = ON` is already
enabled.

```sql
CREATE TABLE IF NOT EXISTS traces (
  trace_id         TEXT PRIMARY KEY,
  parent_trace_id  TEXT,
  link_kind        TEXT,              -- retry | resume | null
  burrow_id        TEXT,
  node_id          TEXT,
  email            TEXT,
  trigger          TEXT NOT NULL,     -- ask | retry | request | purge
  name             TEXT NOT NULL,     -- answer | request | maintenance.purge
  status           TEXT NOT NULL,     -- running | ok | error | cancelled | timeout | interrupted
  started_at       INTEGER NOT NULL,  -- epoch ms
  ended_at         INTEGER,
  duration_ms      INTEGER,
  schema_version   INTEGER NOT NULL,
  attrs_json       TEXT NOT NULL,
  events_json      TEXT NOT NULL,
  error_json       TEXT
);

CREATE INDEX IF NOT EXISTS traces_email
  ON traces(email, started_at);
CREATE INDEX IF NOT EXISTS traces_burrow
  ON traces(burrow_id, started_at);
CREATE INDEX IF NOT EXISTS traces_node
  ON traces(node_id, started_at);
CREATE INDEX IF NOT EXISTS traces_status
  ON traces(status, started_at);

CREATE TABLE IF NOT EXISTS spans (
  trace_id         TEXT NOT NULL,
  span_id          TEXT NOT NULL,
  parent_span_id   TEXT,
  name             TEXT NOT NULL,     -- model.call, model.attempt, graph.check, ...
  kind             TEXT NOT NULL,     -- model | search | asset | graph | check | review |
                                      -- bounce | deliver | stream | push | circuit | http |
                                      -- db | auth | burrow | node | maintenance
  status           TEXT NOT NULL,     -- ok | error | cancelled | timeout | interrupted
  started_at       INTEGER NOT NULL,
  ended_at         INTEGER NOT NULL,
  duration_ms      INTEGER NOT NULL,
  schema_version   INTEGER NOT NULL,
  attrs_json       TEXT NOT NULL,
  events_json      TEXT NOT NULL,
  error_json       TEXT,
  PRIMARY KEY (trace_id, span_id),
  FOREIGN KEY (trace_id) REFERENCES traces(trace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS spans_trace
  ON spans(trace_id, started_at);
CREATE INDEX IF NOT EXISTS spans_name_status
  ON spans(name, status, started_at);
CREATE INDEX IF NOT EXISTS spans_kind
  ON spans(kind, started_at);
```

The root trace is the root span. There is no duplicate root row in `spans`.
Child spans written at the top level use `parent_span_id = trace_id`.

Spans are appended when they end. The trace root is written at start with
`status = running` and closed at end. If the process dies, the startup sweep
marks the root `interrupted`; completed child spans survive.

### Read side

No maintained view. The skill joins `traces` and `spans` at query time; a view
would have to be maintained on every write for no benefit.

The application must not read either table.

## 7. Public API

Four concepts: trace, span, event, attrs.

```ts
type Attr = string | number | boolean | null;

type TraceMeta = {
  name: "answer" | "request" | "maintenance.purge";
  trigger: "ask" | "retry" | "followup" | "gap" | "request" | "purge";
  email?: string;
  burrowId?: string;
  nodeId?: string;
  attrs?: Record<string, Attr>;
};

type SpanMeta = {
  attrs?: Record<string, Attr>;
};

trace.run(meta: TraceMeta, fn: (run: Trace) => Promise<T>): Promise<T>;
trace.traced(name: string, attrs: Record<string, Attr>, fn: () => Promise<T>, describe?: (value: T) => Record<string, Attr>): Promise<T>;
trace.event(name: EventName, attrs: EventAttrs<EventName>): void;
trace.span(name: string, attrs: Record<string, Attr>): SpanHandle; // manual loops/streams only
```

`SpanHandle`:

```ts
type SpanHandle = {
  set(attrs: Record<string, Attr>): void;
  event(name: EventName, attrs: EventAttrs<EventName>): void;
  traced(name: string, attrs: Record<string, Attr>, fn: () => Promise<T>, describe?: (value: T) => Record<string, Attr>): Promise<T>;
  end(status?: "ok" | "cancelled" | "timeout"): void;
  fail(error: unknown): void;
};
```

Rules:

- `trace.run` creates the root and the AsyncLocalStorage context.
- `trace.traced` creates a child of the current span, times it, captures thrown
  errors, and closes it. It returns exactly what `fn` returns and rethrows
  exactly what `fn` throws.
- `trace.span` is only for loops and streams where a callback cannot own the
  lifetime. It must be closed exactly once.
- `trace.event` is a point-in-time fact on the current span.
- If there is no active trace, `trace.traced` runs `fn` untraced. Use
  `trace.run` at every root boundary.
- No hidden retries, no hidden errors, no span IDs in business code.

Example, run and model call:

```ts
return trace.run(
  {
    name: "answer",
    trigger: "ask",
    email: run.email,
    burrowId: node.burrowId,
    nodeId: node.id,
    attrs: {
      parentId: node.parentId ?? "root",
      origin: originKind(node.origin),
      prediction: Boolean(node.prediction),
      attachments: node.attachments.length,
    },
  },
  () => execute(run, node),
);
```

```ts
model: (messages, options) =>
  trace.traced(
    "model.call",
    {
      purpose: options?.purpose ?? "answer",
      model: summary.model.name,
      host: summary.model.host,
      tools: options?.tools?.length ?? 0,
    },
    () => complete(messages, options),
    (reply) => ({
      finish: reply.finishReason ?? null,
      reasoning: reply.reasoning.length,
      prompt: reply.usage?.promptTokens ?? null,
      completion: reply.usage?.completionTokens ?? null,
      toolCalls: reply.toolCalls.length,
    }),
  ),
```

Example, existing `step` call sites stay one line:

```ts
trace.traced(
  "search.call",
  { query, kind, host: host ?? null },
  () => search(query, signal),
  (text) => ({ chars: text.length }),
);
```

## 8. Instrumentation map

| Boundary | Span / event | Key attrs |
| --- | --- | --- |
| HTTP request | root `request` trace | method, path, httpStatus |
| Ask run | root `answer` | trigger, parentId, origin, prediction, attachments, model, promptVersion, promptHash |
| Model logical call | `model.call` | purpose, model, host, tools |
| Model conversation | events `model.request`, `model.response` | purpose, messages, reply, reasoning |
| Model HTTP attempt | `model.attempt` | attempt, httpStatus, ms, finish, usage, contentType, textChars, reasoningChars, refusalChars, rawChars |
| Model retry | event `model.retry` on `model.call` | attempt, delayMs, reason |
| Search | `search.call` | query, kind, host, chars |
| Asset | `asset.fetch` | url, kind, bytes |
| Graph generate | `graph.generate` | round |
| Static check | `graph.check` | round; `body.check` event |
| Critic review | `graph.review` | round; `review.issues` event |
| Bounce | `graph.bounce` | round; `bounce` event |
| Delivery | `graph.deliver` | round; `answer.header` event |
| Stream attach | `stream.attach` | lastEventId, reconnect |
| Push | `push.notify` | kind, status |
| Circuit state | zero-duration `circuit.state` | from, to, failures, cooldownMs |
| DB write | `db.write` | table, op, ms |
| Auth | `auth.request` | step, status |
| Burrow / node mutation | `burrow.*`, `node.*` | action, status |
| Purge | root `maintenance.purge` | deletedSuccess, deletedFailure, interrupted, ms |

Do not create spans for tokens, individual characters, or every DB read.
Token pacing is one event with `tokens` and `ms`.

## 9. High resolution and duplication rules

Store more events, not redundant data.

- Root trace owns the run summary: email, burrow, node, trigger, model, prompt
  version/hash, token totals, source count, follow-up count, final status.
- Child spans own operation details: attempts, retries, check errors, review
  rounds, bounce decisions, stream reconnects, push outcomes.
- Do not store both a `run.start` log and a root trace; the root is the start.
- Do not store both a `model.call` log and a model span; the span is the record.
- Do not store both a `run.done` log and a root close; the close is the record.
- Full conversations are a temporary debugging capture, not the default
  contract. While enabled, `model.request` stores the exact messages sent and
  `model.response` stores the reply plus reasoning. Image bytes are elided.
  `promptHash`, `answerChars`, `usage`, `finish`, `sources`, and `followups`
  remain the compact summary.
- Do not store the email on every span. It lives on the root; the view joins.
- Do not store the trace ID on node rows. Query by node and time.
- Do not store per-token rows.
- Do not store `tool` output bodies unless the failure cannot be explained
  otherwise. Store `chars`, `hash`, and the failure reason.
- Long `detail` is allowed on failure spans only: provider error body,
  check errors, critic objections, tool failure reason. Default
  soft cap is 128 KB with `truncated: true`; this is a DB safeguard, not
  redaction.
- Email is stored verbatim. Credentials are never captured.

## 10. Non-continuum cases

### Model retries

One logical `model.call` with N `model.attempt` children. Each attempt has its
own status and diagnostics. The parent has `model.retry` events with attempt,
delay, and reason. Do not create a new trace for an HTTP retry.

### Run retry

A retry is a new trace:

```sql
parent_trace_id = <previous trace_id>
link_kind = 'retry'
```

The node id stays the same. Query by node to see the full retry chain.

### Stream reconnects and reattaches

The run trace outlives the HTTP request. The `Run` object holds the trace.
Reattach handlers call `run.trace.traced("stream.attach", ...)` explicitly;
AsyncLocalStorage does not cross requests. A reconnect is a new `stream.attach`
span with `reconnect: true`. Do not create a new run trace for a reconnect.

### Bounce loops

`graph.check` -> `graph.review` -> `graph.bounce` -> `graph.generate` appear as
sibling spans with a `round` attr. The bounce event names the branch, failure
classes, and whether ancestry was reset. No special trace shape.

### Cancel and timeout

Status is `cancelled` or `timeout`, not `error`. The root still closes. The
attempt/operation span that was interrupted gets the same status.

### Process restart

At startup, before serving:

```sql
UPDATE traces
SET status = 'interrupted',
    ended_at = :now,
    duration_ms = :now - started_at
WHERE status = 'running'
  AND started_at < :now - :graceMs;
```

Completed child spans survive. The missing child span is the signal that the
process died inside it.

### Many runs per node

Query `traces WHERE node_id = ? ORDER BY started_at`. The latest root is the
latest run. `parent_trace_id` gives the retry chain.

## 11. Retention and purger

Defaults:

- successful traces: 7 days
- error / timeout / cancelled / interrupted traces: 30 days
- purge interval: 6 hours, plus once at startup
- grace before treating a running trace as interrupted: max run timeout + 1 hour

Delete roots; spans cascade:

```sql
DELETE FROM traces
WHERE (status IN ('error', 'timeout', 'cancelled', 'interrupted')
       AND started_at < :failureCutoff)
   OR (status = 'ok'
       AND started_at < :successCutoff);
```

The purger writes a `maintenance.purge` trace with counts:
`deletedSuccess`, `deletedFailure`, `interrupted`, `oldestKept`, `ms`.
That trace is subject to the same retention.

Do not `VACUUM` on every purge. If file growth matters, use
`PRAGMA incremental_vacuum` periodically or enable incremental auto-vacuum at
database initialization.

## 12. Read contract and skill

There is no TypeScript read API. The read API is:

- the `traces` and `spans` tables,
- `skills/trace-query/SKILL.md` with the schema and prewritten queries.

Rules for all code:

- Only `trace-store.ts` touches `traces` / `spans`.
- Only the purger and the skill read them.
- Business logic must never use trace data for product behavior.
- Do not add a CLI.
- Do not add a `/traces` endpoint unless a future support UI is explicitly
  approved. The skill is the interface.

The skill must include common queries for:

- latest traces by node,
- all telemetry by node,
- all telemetry by burrow,
- by email,
- recent failures,
- empty-reply diagnostics,
- model attempts and retries,
- bounce rounds and check errors,
- critic blockers,
- slow spans,
- circuit opens,
- push failures,
- stream reconnects,
- token usage,
- prompt versions/hashes,
- trace tree by trace ID,
- retry chains,
- retention / oldest trace.

## 13. Business-logic cleanliness

The expected business-logic diff:

- one `trace.run` wrapper at the run boundary,
- one `trace.traced` in the existing model provider wrapper,
- `step(...)` becomes `trace.traced(...)` at existing call sites,
- one graph-node wrapper in `buildGraph` (`trace.traced("graph.<node>", ...)`),
- one `trace.traced` in `postToProvider` for attempts and retry events,
- one `trace.traced` in push,
- one `trace.traced` in the circuit-state callback,
- HTTP/auth/burrow/node handlers wrapped at their route boundary.

No business module builds span IDs, timestamps, parent links, JSON, SQL, or
retention decisions.

## 14. Failure handling

- Tracing is best effort. Sink/store failures never change a run's outcome.
- If the store is unavailable, write one stderr line and drop the span.
- Writes are synchronous at span close. A failing write drops that span and
  warns once on stderr; there is no buffered queue.
- `trace.run` returns the function result; tracing errors are swallowed.
- `traced` rethrows the original error unchanged.
- Do not wrap tracing in the same try/catch that handles business failures.

## 15. Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `TRACE_ENABLED` | `1` | master switch |
| `TRACE_STDOUT` | `1` | print closed spans/roots to stdout |
| `TRACE_SUCCESS_RETENTION_DAYS` | `7` | success TTL |
| `TRACE_FAILURE_RETENTION_DAYS` | `30` | failure TTL |
| `TRACE_PURGE_INTERVAL_MS` | `21600000` | 6 hours |
| `TRACE_DETAIL_MAX_BYTES` | `131072` | soft cap for failure detail |
| `TRACE_CONVERSATIONS` | `1` | temporarily store full model messages, reply, and reasoning |
| `TRACE_GRACE_MS` | run timeout + 1h | age before a `running` root is interrupted |

## 16. Migration plan

1. Add `trace-schema.ts`, `trace-store.ts`, `trace.ts`; write to SQLite and
   stdout. No behavior change.
2. Wrap the run in `trace.run`; replace `step` with `trace.traced`; add the
   model span. Remove `run.start`, `run.provider`, `model.call`,
   `model.call.failed`, and `run.done` logs.
3. Wrap graph nodes in one helper; convert checks, reviews, bounces, search,
   asset, stream, push, and circuit events.
4. Wrap HTTP/auth/burrow/node routes with request traces.
5. Add the purger, interrupted sweep, and maintenance trace.
6. Add `skills/trace-query/SKILL.md`.
7. Delete `log.ts`. Application events are spans and span events.
8. Add boundary tests that prevent business modules from importing
   `trace-store.ts`.
9. Verify empty reply, retry, reconnect, cancel, timeout, and purge with
   integration tests.

## 17. Success criteria

- A node query returns one tree per run with model attempts, retries, checks,
  reviews, bounces, delivery, stream, push, and circuit state.
- A burrow query returns every node's telemetry.
- An email query returns all runs for that account.
- Empty replies show `contentType`, `textChars`, `reasoningChars`,
  `refusalChars`, finish, usage, and the exact card error.
- A retry is linked to the previous trace, not mixed into it.
- Reconnects are visible without creating a new run trace.
- Old success traces are purged; failures last longer.
- Business logic contains no tracing plumbing beyond boundary calls.
- There is no parallel structured logging path.
