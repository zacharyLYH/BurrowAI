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
