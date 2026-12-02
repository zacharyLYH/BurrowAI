# Token stats — lineage size

## Goal

Surface one provider-reported number per card: how many tokens the current lineage carries. Mimic a coding CLI status line: dim, terse, no badges. This is a small nice-to-have, never a blocker.

## What we surface

**ctx** — the tokens in this lineage: the first prompt plus the final answer.

We do not surface run totals, output length, or dollars. The API reports token counts only, and the shared ancestry is re-counted on every model call, so a run sum is not lineage size.

## Source of truth: the provider only

No estimation, no tokenizer. The value comes from the provider's `usage` block.

- `ctx = first_prompt_tokens + final_completion_tokens`
  - `first_prompt_tokens` is the first generate call's `prompt_tokens` this turn (system + lineage + this question + tools).
  - `final_completion_tokens` is the last answer call's `completion_tokens`.
  - The next question is unknown and excluded by design. The gap call is excluded: it runs after the answer and does not change the lineage.
  - This is not the model's context-window limit; it is how much this lineage currently occupies.

If the provider omits `usage`, the number is absent and the strip does not render.

## Data

Add `ctx_tokens` to the existing `nodes` table (no migration; zero users, edit the schema in place). There is no page aggregate: summing `ctx_tokens` across branches would double-count shared ancestors.

## Streaming

Answer-call usage is known before the graph reaches `streamAnswer`, so emit the number on the existing `meta` event and it arrives with the header. The strip only needs to look settled once `status === "answered"`.

## Presentation

CLI status line, not a stat card: lowercase key, `k` suffix, `font-mono`, `text-muted-foreground`, dim. No boxes, borders-as-decoration, or color.

Card strip, inside the card frame at the bottom (after follow-up chips, above the prediction panel and the `+ Ask follow-up` handle):

```
├─────────────────────────────────────────┤
│ ctx 4.8k                                 │
└─────────────────────────────────────────┘
```

## Invariants

- Provider token counts only; never estimate.
- `ctx` is the current lineage, not a forecast; the unknown next question is excluded.
- One strip per card; prediction tokens are not part of lineage size.
- Absent `usage` means no strip, no error.
- The strip is the quietest element on the card and never blocks answering or streaming.

## Exit

Each answered card whose provider reports usage shows a dim `ctx <n>` line at its bottom. There is no page-level total and no dollar figure.
