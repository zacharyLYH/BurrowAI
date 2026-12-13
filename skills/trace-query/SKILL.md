---
name: trace-query
description: Query BurrowAI traces and spans in SQLite. Use when diagnosing a node, burrow, email, retry, timeout, empty reply, model/search failure, circuit state, push, stream, or retention.
---

# Trace query

Traces live in the same SQLite file as the app. There is no read API and no
maintained view; join `traces` and `spans` at query time.

- `traces` is one row per run or request. The root span is the trace row itself.
- `spans` is child operations. `parent_span_id = trace_id` for top-level children.
- `email`, `burrow_id`, and `node_id` live only on the root. Join to get them.
- `attrs_json`, `events_json`, and `error_json` are JSON text.
- Credentials are never captured. Email is stored verbatim.
- Spans cascade when their trace is deleted.

```sh
sqlite3 -header -column apps/api/data/burrowai.db
```

Replace `NODE`, `BURROW`, `EMAIL`, and `TRACE` with quoted values.

## Latest traces by node

```sql
SELECT trace_id, trigger, name, status, started_at, duration_ms,
       parent_trace_id, link_kind
FROM traces
WHERE node_id = 'NODE'
ORDER BY started_at DESC;
```

## All telemetry by node

```sql
SELECT trace_id, trace_id AS span_id, NULL AS parent_span_id, name, 'run' AS kind,
       status, started_at, ended_at, duration_ms, burrow_id, node_id, email, trigger,
       schema_version, attrs_json, events_json, error_json
FROM traces WHERE node_id = 'NODE'
UNION ALL
SELECT s.trace_id, s.span_id, s.parent_span_id, s.name, s.kind, s.status,
       s.started_at, s.ended_at, s.duration_ms, t.burrow_id, t.node_id, t.email,
       t.trigger, s.schema_version, s.attrs_json, s.events_json, s.error_json
FROM spans s JOIN traces t ON t.trace_id = s.trace_id
WHERE t.node_id = 'NODE'
ORDER BY started_at;
```

## All telemetry by burrow

```sql
SELECT t.trace_id, t.node_id, t.trigger, t.status, t.started_at, t.duration_ms,
       s.span_id, s.parent_span_id, s.name, s.kind, s.status AS span_status,
       s.duration_ms AS span_ms, s.attrs_json, s.events_json, s.error_json
FROM traces t LEFT JOIN spans s ON s.trace_id = t.trace_id
WHERE t.burrow_id = 'BURROW'
ORDER BY t.started_at, s.started_at;
```

## By email

```sql
SELECT trace_id, burrow_id, node_id, trigger, name, status, started_at, duration_ms,
       error_json
FROM traces
WHERE email = 'EMAIL'
ORDER BY started_at DESC;
```

## Recent failures

```sql
SELECT trace_id, email, burrow_id, node_id, trigger, name, status, started_at,
       duration_ms, error_json
FROM traces
WHERE status IN ('error', 'timeout', 'cancelled', 'interrupted')
ORDER BY started_at DESC
LIMIT 50;
```

## Empty reply diagnostics

```sql
SELECT t.trace_id, t.node_id, t.started_at, s.attrs_json, s.error_json
FROM traces t JOIN spans s ON s.trace_id = t.trace_id
WHERE s.name = 'model.call'
  AND (s.error_json LIKE '%EmptyReply%' OR s.status = 'error')
ORDER BY t.started_at DESC
LIMIT 50;
```

The `model.call` attrs carry `finish`, `prompt`, `completion`, `cached`,
`cacheWrite`, and `toolCalls`. `cached` is the provider's cached-token count;
zero means no prefix cache hit.
The `error_json` diagnostics carry `contentType`, `textChars`,
`reasoningChars`, `refusalChars`, `rawChars`, and part keys.

## Model attempts and retries

```sql
SELECT t.trace_id, t.node_id, s.name, s.status, s.started_at, s.duration_ms,
       s.attrs_json, s.error_json
FROM spans s JOIN traces t ON t.trace_id = s.trace_id
WHERE t.node_id = 'NODE' AND s.name IN ('model.call', 'model.attempt')
ORDER BY s.started_at;
```

```sql
SELECT t.node_id, t.trace_id, s.span_id, s.attrs_json AS call_attrs,
       s.events_json
FROM spans s JOIN traces t ON t.trace_id = s.trace_id
WHERE s.name = 'model.call'
  AND s.events_json LIKE '%model.retry%'
ORDER BY t.started_at DESC;
```

## Bounce rounds and critic findings

```sql
SELECT t.node_id, t.trace_id, s.span_id, s.name, s.attrs_json, s.events_json
FROM spans s JOIN traces t ON t.trace_id = s.trace_id
WHERE s.name IN ('graph.check', 'graph.review', 'graph.bounce', 'graph.generate')
  AND (s.events_json LIKE '%body.check%' OR s.events_json LIKE '%review.issues%'
       OR s.events_json LIKE '%bounce%')
ORDER BY t.started_at DESC, s.started_at;
```

## Full model conversations

`model.request` and `model.response` events carry the exact messages, reply,
and reasoning. Images are stored as `data:image/...;<omitted>`. Set
`TRACE_CONVERSATIONS=0` to stop capturing them.

```sql
SELECT t.node_id, t.trace_id, s.span_id, e.value AS event
FROM spans s
JOIN traces t ON t.trace_id = s.trace_id
JOIN json_each(s.events_json) e
WHERE s.name IN ('model.call', 'recap.writer', 'recap.critic')
  AND json_extract(e.value, '$.name') IN ('model.request', 'model.response')
ORDER BY t.started_at DESC, s.started_at, e.key;
```

```sql
SELECT json_extract(e.value, '$.attrs.reasoning') AS reasoning
FROM spans s
JOIN traces t ON t.trace_id = s.trace_id
JOIN json_each(s.events_json) e
WHERE t.node_id = 'NODE'
  AND json_extract(e.value, '$.name') = 'model.response'
  AND json_extract(e.value, '$.attrs.reasoning') != ''
ORDER BY t.started_at DESC;
```

## Slow spans

```sql
SELECT t.node_id, t.trace_id, s.span_id, s.name, s.kind, s.status,
       s.duration_ms, s.attrs_json
FROM spans s JOIN traces t ON t.trace_id = s.trace_id
ORDER BY s.duration_ms DESC
LIMIT 50;
```

## Circuit opens

```sql
SELECT t.node_id, t.trace_id, s.span_id, s.attrs_json, s.started_at
FROM spans s JOIN traces t ON t.trace_id = s.trace_id
WHERE s.name = 'circuit.state'
  AND json_extract(s.attrs_json, '$.to') = 'open'
ORDER BY s.started_at DESC;
```

## Push failures

```sql
SELECT t.node_id, t.trace_id, s.span_id, s.status, s.attrs_json, s.error_json
FROM spans s JOIN traces t ON t.trace_id = s.trace_id
WHERE s.name = 'push.notify'
ORDER BY s.started_at DESC
LIMIT 50;
```

## Stream reconnects and attaches

```sql
SELECT t.node_id, t.trace_id, s.span_id, s.attrs_json, s.events_json, s.started_at
FROM spans s JOIN traces t ON t.trace_id = s.trace_id
WHERE s.name = 'stream.attach'
ORDER BY s.started_at DESC
LIMIT 50;
```

`attrs_json.reconnect` is true when the client presented `last-event-id`; a
reconnect is a new attach span, never a new run trace.

## Token usage and prompt versions

```sql
SELECT node_id, trace_id, started_at, duration_ms,
       json_extract(attrs_json, '$.calls') AS calls,
       json_extract(attrs_json, '$.ctx') AS ctx_tokens,
       json_extract(attrs_json, '$.chars') AS answer_chars,
       json_extract(attrs_json, '$.model') AS model,
       json_extract(attrs_json, '$.promptVersion') AS prompt_version,
       json_extract(attrs_json, '$.promptHash') AS prompt_hash
FROM traces
WHERE node_id = 'NODE'
ORDER BY started_at DESC;
```

```sql
SELECT t.node_id, s.attrs_json
FROM spans s JOIN traces t ON t.trace_id = s.trace_id
WHERE s.name = 'model.call'
ORDER BY s.started_at DESC
LIMIT 50;
```

## Trace tree by trace ID

```sql
SELECT trace_id, trace_id AS span_id, NULL AS parent_span_id, name, 'run' AS kind,
       status, started_at, duration_ms, attrs_json, events_json, error_json
FROM traces WHERE trace_id = 'TRACE'
UNION ALL
SELECT trace_id, span_id, parent_span_id, name, kind, status, started_at,
       duration_ms, attrs_json, events_json, error_json
FROM spans WHERE trace_id = 'TRACE'
ORDER BY started_at;
```

## Retry chains

```sql
SELECT trace_id, parent_trace_id, link_kind, trigger, status, started_at,
       duration_ms, error_json
FROM traces
WHERE node_id = 'NODE'
ORDER BY started_at;
```

## Retention and oldest trace

```sql
SELECT status, count(*) AS rows, min(started_at) AS oldest, max(started_at) AS newest
FROM traces
GROUP BY status;
```

```sql
SELECT trace_id, name, trigger, status, started_at, duration_ms
FROM traces
ORDER BY started_at
LIMIT 10;
```
