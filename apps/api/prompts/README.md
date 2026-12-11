# Prompt files

One style: model-facing copy lives here, never inline in TypeScript.

- `system.md` — the shared policy: voice, linearity, sources, tools, output.
- `card-mode-root.md` / `card-mode-child.md` — picked by `isRoot` and appended
  last, so the system message ends with this card's limit and the send check.
- `hard-requirement-directive.md` — the rare escalation after repeated failures.
- `bounce-repair.md` / `bounce-restart.md` — the revision user turn: after the
  assistant's draft for a repair, folded into the current user turn for a restart.
- `critic-*`, `gap-*`, `recap-*`, `provider-check`, `structured-correction` —
  their own system/user messages for their own jobs.

Per-turn data (question, preset, quoted passage, attachments) belongs in the
user message, not the system message. `prompts.ts` is the only loader.
`fillPrompt` substitutes `{{placeholders}}` literally. `prompt-builder.ts` owns
message order, history, and data only.
