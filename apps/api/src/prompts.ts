import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const read = (file: string) =>
  readFileSync(new URL(`../prompts/${file}`, import.meta.url), "utf8").trim();

export const SYSTEM_PROMPT = read("system.md");
export const PASSAGE_DIRECTIVE = read("passage.md");
export const REPAIR_PROMPT = read("repair.md");
export const GAP_PROMPT = read("gap.md");
export const GAP_SYSTEM_PROMPT = read("gap-system.md");
export const ROOT_DIRECTIVE = read("root.md");
export const ALIGN_PROMPT = read("align.md");
export const ALIGN_SYSTEM_PROMPT = read("align-system.md");
export const RECAP_RULES = read("recap-rules.md");
export const RECAP_WRITER_PROMPT = read("recap-writer.md");
export const RECAP_CRITIC_PROMPT = read("recap-critic.md");

// A prompt edit changes the hash, so a trace says which contract produced it.
export const PROMPT_VERSION = "1";
export const PROMPT_HASH = createHash("sha256")
  .update([SYSTEM_PROMPT, ROOT_DIRECTIVE, PASSAGE_DIRECTIVE].join("\n"))
  .digest("hex")
  .slice(0, 16);
