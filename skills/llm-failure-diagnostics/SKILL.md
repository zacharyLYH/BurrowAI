---
name: llm-failure-diagnostics
description: Investigate BurrowAI model/provider failures from Docker JSON logs and the SQLite node row. Covers useful queries, response-shape diagnostics, and the traps that make "empty reply" investigations go wrong.
---

# LLM failure diagnostics

## Read the evidence, not the error string

`EmptyReplyError` means `message.content` was not a non-empty string and there were no tool calls. It does **not** prove the provider generated nothing.

Check `model.call` first. When `TRACE_CONVERSATIONS` is on, its `model.request` and `model.response` events carry the exact messages, reply, and reasoning:

- `purpose`: `answer`, `review`, or `gap`
- `errorName`, `finish`
- `contentType`, `textChars`, `contentParts`, `partTypes`, `contentKeys`
- `messageKeys`, `reasoningChars`, `refusalChars`
- `prompt`, `completion`, `rawChars`
- `model`, `modelHost`, `ms`

A reply with `finish=stop`, output tokens > 0, and `textChars=0` is usually reasoning-only or an array with no text parts, not a provider outage.

## Workflow

1. Get node id, burrow id, and rough time from the report. Switch to node id immediately; do not keep using the email.
2. Pull non-HTTP logs for the node.
3. Reconstruct calls in order. Note `purpose`, `finish`, `toolCalls`, `prompt`/`completion`.
4. Follow `body.check` -> `review.issues` -> `bounce`, then the next `purpose=answer` round.
5. Read the terminal `node.done`/`node.error` row or root trace attrs for status, calls, ctx, chars, error.
6. Check `push.notify.failed` and the push subscription if a notification was expected.
7. Confirm the stored row with the DB query below.
8. Read the captured conversation before adding anything. Only add shape attrs if the conversation still does not answer the question.

## Useful queries

Container and log window:

```sh
docker ps --format '{{.Names}}\t{{.Status}}' | grep burrowai
docker inspect -f '{{.State.StartedAt}}' burrowai-api-1
```

All non-HTTP lines for one node:

```sh
docker logs burrowai-api-1 --since 6h 2>&1 \
  | grep '<node-id>' \
  | grep -v '"event":"http"'
```

Only the interesting events:

```sh
docker logs burrowai-api-1 --since 6h 2>&1 \
  | grep -E '"event":"(model.call|model.retry|graph.check|graph.review|graph.bounce|run.progress|push.notify)"'
```

Recent failures:

```sh
docker logs burrowai-api-1 --since 24h 2>&1 \
  | grep '"event":"run.done"' \
  | grep '"status":"failed"' \
  | tail -20
```

Empty replies and review calls:

```sh
docker logs burrowai-api-1 --since 24h 2>&1 | grep '"errorName":"EmptyReplyError"'
docker logs burrowai-api-1 --since 24h 2>&1 | grep '"purpose":"review"'
```

Pretty-print JSON logs when `jq` exists:

```sh
docker logs burrowai-api-1 --since 6h 2>&1 | jq -c 'select(.event=="model.call")'
```

Stored node row (read-only; do not select markdown or user data unless needed):

```sh
docker exec burrowai-api-1 node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("/data/burrowai.db", { readOnly: true });
console.log(db.prepare(
  "select id,status,error,ctx_tokens,length(markdown) as chars from nodes where id=?"
).all("NODE_ID"));
'
```

`DATA_DIR` overrides `/data`; the DB is `$DATA_DIR/burrowai.db`. The container has no `sqlite3` CLI, so use `node:sqlite`.

## Log glossary

- `model.call`: successful call. `purpose`, model/host, latency, tools, usage, finish.
- `model.request` / `model.response`: temporary full conversation capture, including reasoning.
- `body.check`: static check errors and word count.
- `review.issues`: critic blocking and minor findings.
- `bounce`: repair/restart branch, classes, ancestry reset, hard rule.
- Root trace attrs: terminal status, calls, ctx, chars, sources, followups, error.
- `push.notify.failed`: push delivery failure. Successes are not logged.
- `circuit.state`: breaker opened/closed; can mask the original provider error.

## Traps and fixes

1. **Container restart wipes old logs.** Capture before redeploy. Use `--since` and check `StartedAt`; the DB keeps the final status/error.
2. **HTTP lines drown the signal.** Always filter `'"event":"http"'`.
3. **`rg` may be missing.** Use `grep` or the Grep tool; do not assume ripgrep.
4. **JSON vs text logs.** Docker emits JSON; a terminal emits text. Use `jq` for JSON.
5. **The error string is not the cause.** Read `errorName`, `finish`, and diagnostics.
6. **Output tokens do not mean content.** Reasoning tokens count even when text is empty. Array text is parsed as content.
7. **A retry is not a controlled experiment.** It re-runs search, so the answer and repair prompt differ. One success does not prove a fix.
8. **Same session and model.** Retry reuses `sessionId=node.id`; deterministic failures repeat.
9. **The circuit breaker hides the root cause.** Repeated empty replies open the model circuit; check `circuit.state`.
10. **PII and secrets.** Conversation events contain user content and reasoning. Keep them local, redact emails in docs, and never print API keys or provider rows.
11. **Older builds lack diagnostics.** Confirm the deployed build includes the `contentType`/`reasoningChars` fields.
12. **Push silence is not proof of no run.** Failure push is best-effort; check `push.notify.failed` and the subscription.
13. **Mock-provider markers.** `## Gap`, `zzfail`, `zzempty`, `zztimeout`; critic calls are the only structured `response_format` calls.

## Case study

2026-12-06, node `3ef35251...`:

- Retry failed at repair: `EmptyReplyError`, `finish=stop`, 1745 ms, no failure push.
- Answer cited 2 invalid URLs. One was a case-only X handle mismatch (false positive); one was not a result URL.
- A later retry succeeded with 6 calls: 3 answer/research calls, 1 repair (896 tokens), 1 align (510 -> 520 words); 4 invalid URLs were fixed. Same model and node, different search results.
- Conclusion: instrumentation and failure push were added; the empty reply was not reproduced. Do not call it fixed or an anomaly. The shape is still unknown until the diagnostics fire.

## Code map

- `apps/api/src/llm.ts`: parsing, `EmptyReplyError`, diagnostics, retry.
- `apps/api/src/runs.ts`: run trace attrs, terminal notify, gap.
- `apps/api/src/graph.ts`: `purpose`, generate/check/review/bounce flow.
- `apps/api/src/trace.ts`, `trace-store.ts`: span capture and storage; read them
  with the `trace-query` skill.
- `apps/api/src/push.ts`: completion/failure payloads.
- `tests/mock-provider.ts`, `tests/mock-push.ts`: local repro and push assertions.

## Rule

Read the captured conversation first. If it cannot explain the failure, add shape attrs and reproduce. Never write a postmortem that says "provider anomaly" without `contentType`, reasoning, and usage evidence.
