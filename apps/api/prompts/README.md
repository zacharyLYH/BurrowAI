# Prompt files

One style: model-facing copy lives here, never inline in TypeScript.

- `*-directive.md` — a complete system-prompt fragment, including its wrapper tag.
- `*-system.md` — a complete system message.
- everything else — a complete user message or shared rule section.

`prompts.ts` is the only loader. `fillPrompt` substitutes `{{placeholders}}`
literally. `prompt-builder.ts` owns message order, history, and data only.
