import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// Prompt copy lives in ../prompts/*.md; this module is its only loader and
// placeholder filler.
const readPromptFile = (fileName: string) =>
  readFileSync(new URL(`../prompts/${fileName}`, import.meta.url), "utf8").trim();

export const SYSTEM_PROMPT = readPromptFile("system.md");
export const CARD_MODE_ROOT_PROMPT = readPromptFile("card-mode-root.md");
export const CARD_MODE_CHILD_PROMPT = readPromptFile("card-mode-child.md");
export const VOICE_REMINDER_PROMPT = readPromptFile("voice-reminder.md");
export const HARD_REQUIREMENT_DIRECTIVE = readPromptFile("hard-requirement-directive.md");
export const BOUNCE_REPAIR_PROMPT = readPromptFile("bounce-repair.md");
export const BOUNCE_RESTART_PROMPT = readPromptFile("bounce-restart.md");
export const CRITIC_SYSTEM_PROMPT = readPromptFile("critic-system.md");
export const CRITIC_PROMPT = readPromptFile("critic.md");
export const CRITIC_FOLLOWUPS_ROOT_DIRECTIVE = readPromptFile("critic-followups-root-directive.md");
export const CRITIC_FOLLOWUPS_DRILL_DIRECTIVE = readPromptFile("critic-followups-drill-directive.md");
export const STRUCTURED_CORRECTION_PROMPT = readPromptFile("structured-correction.md");
export const PROVIDER_CHECK_PROMPT = readPromptFile("provider-check.md");
export const GAP_PROMPT = readPromptFile("gap.md");
export const GAP_SYSTEM_PROMPT = readPromptFile("gap-system.md");
export const RECAP_RULES = readPromptFile("recap-rules.md");
export const RECAP_WRITER_PROMPT = readPromptFile("recap-writer.md");
export const RECAP_WRITER_DRAFT_PROMPT = readPromptFile("recap-writer-draft.md");
export const RECAP_WRITER_REVISION_PROMPT = readPromptFile("recap-writer-revision.md");
export const RECAP_CRITIC_PROMPT = readPromptFile("recap-critic.md");
export const RECAP_CRITIC_USER_PROMPT = readPromptFile("recap-critic-user.md");

// A value is substituted literally: a body may contain `$&` or a second `{{body}}`.
export const fillPrompt = (template: string, values: Record<string, string>) =>
  Object.entries(values).reduce(
    (filledTemplate, [placeholder, value]) =>
      filledTemplate.replaceAll(`{{${placeholder}}}`, () => value),
    template,
  );

// A prompt edit changes the hash, so a trace says which contract produced it.
// Every prompt an ask can reach is in the hash; recap has its own contract.
export const PROMPT_VERSION = "17";
export const PROMPT_HASH = createHash("sha256")
  .update(
    [
      SYSTEM_PROMPT,
      CARD_MODE_ROOT_PROMPT,
      CARD_MODE_CHILD_PROMPT,
      VOICE_REMINDER_PROMPT,
      HARD_REQUIREMENT_DIRECTIVE,
      BOUNCE_REPAIR_PROMPT,
      BOUNCE_RESTART_PROMPT,
      CRITIC_SYSTEM_PROMPT,
      CRITIC_PROMPT,
      CRITIC_FOLLOWUPS_ROOT_DIRECTIVE,
      CRITIC_FOLLOWUPS_DRILL_DIRECTIVE,
      STRUCTURED_CORRECTION_PROMPT,
      GAP_SYSTEM_PROMPT,
      GAP_PROMPT,
    ].join("\n"),
  )
  .digest("hex")
  .slice(0, 16);
