# Card compose: generator and critic

Status: Implemented
Date: 2026-12-09
Scope: answer generation, critique loop, card meta, completion budget, tracing
Motivation: a card shipped with a one-letter non-English body and a garbled title. The investigation found two defects worth fixing: a structured reply cannot use tools, and nothing sent a bad draft back.

## Shape

```
generator (free-form, tools, no schema)
    ↓ body
critic · static checks ──── fail ───→ bounce
    ↓ pass
critic · llm review (structured: issues, meta) ── blocking ──→ bounce
    ↓ pass
stream body and meta to the card
```

A bounce returns to the generator with the blocking issues. At most six bounces, all inside a thirty-minute budget.

## Steps

1. **Generator.** Free-form prose with tools available and no `response_format`. It loops on tool calls as today. It is the only producer of text.
2. **Critic, static tier.** The checks we already have: language and script agreement with the ask, substance floor, code fences, KaTeX, mermaid, links against evidence, and the shape of the meta. Free and exact. A failure bounces without paying for a model call.
3. **Critic, llm tier.** One structured call returning the blocking issues with a failure class, and the card's title and follow-ups. The blocking list is the verdict. It reads the ask and the body; it never rewrites.
4. **Bounce.** Repair-shaped, keeping the draft, for mechanical failures. Restart-shaped, dropping the draft, for identity failures: wrong language, empty or off-topic body. The generator sees the branch, its own draft, and the blocking issues, never the whole thread.
5. **Accept.** Ship the body and the meta from the round that passed.

## Rules

- Only blocking issues bounce. Minor ones are reported and ignored.
- A repeated failure class escalates: first a context reset that drops the ancestors, then a hard directive in the system prompt.
- On exhaustion, ship the last draft that passed the static tier when the objections were minor, and fail the card with the named reason when they were blocking.
- Meta is produced on every llm review and ships from the accepting round, so it always describes the body it names.
- The old alignment drift guard goes away with the alignment pass. The evidence-link check and the critic's read replace it.

## Evidence

| probe | result |
|---|---|
| structured vs free prose, same prompt | structured reasoned as much, 3.3k vs 3.9k chars; 20+ calls, zero junk |
| factual ask with tools, free-form | 2/2 calls searched |
| factual ask with tools and a schema | 0/1 searched, answered a live price from memory |
| 1,200-token cap | 4/11 replies truncated and unparseable |
| 200k cap | 0/14 truncated |
| production shape, no `max_tokens` | one call ran past three minutes |

Read plainly: the schema does not damage reasoning, it disables tools. The junk was a provider event, so the gates stay as the floor. Truncation is a budget problem, not a format problem.

## Budget

- `max_tokens` explicit and high per call. `finish_reason: "length"` becomes its own retryable error instead of surfacing as "invalid JSON".
- Six bounces, thirty minutes wall clock.
- `LLM_TIMEOUT_MS` is 300 s, `RUN_TIMEOUT_MS` is 30 min, and `TRACE_GRACE_MS` follows `RUN_TIMEOUT_MS`.
- `LLM_MAX_TOKENS` defaults to 200k and is sent on every chat call.
- Record `finishReason` and reasoning per call on `model.call`. While `TRACE_CONVERSATIONS` is on, `model.request` and `model.response` also store the full conversation, reply, and reasoning.

## Not building

- Plan or research phase split: measured no benefit and costs a call.
- A separate header agent: superseded by the critic's meta.
- A schema on the generator: it disables tools.
- A rejection path inside alignment: there is no alignment pass.

## Open risks

- Six bounces means silence before the first token, so the card has to show per-round progress or it looks hung.
- A systematic model failure still fails, after the cap, with a reason. Correct, but not a recovery.
- The `"э"` incident remains unexplained. The instrumentation is how the next one gets diagnosed instead of reconstructed.
