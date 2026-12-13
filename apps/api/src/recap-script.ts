import type { Node, RecapScript, RecapSpeaker } from "@burrowai/types";
import { jsonSchemaFormat, type ChatMessage, type Checked } from "./llm.ts";
import {
  fillPrompt,
  RECAP_CRITIC_PROMPT,
  RECAP_CRITIC_USER_PROMPT,
  RECAP_RULES,
  RECAP_WRITER_DRAFT_PROMPT,
  RECAP_WRITER_PROMPT,
  RECAP_WRITER_REVISION_PROMPT,
} from "./prompts.ts";
import { isRecord, wordCount } from "./text.ts";

// One writer input caps at 60 cards / 40k words; the rest is named, never
// silently dropped.
const MAX_CARDS = 60;
const MAX_SNAPSHOT_WORDS = 40_000;
const MIN_SCRIPT_WORDS = 650;
const MAX_SCRIPT_WORDS = 900;
// Shape limits are shared by the schema and its checker, so they cannot drift.
const MIN_TURNS = 8;
const MAX_TURNS = 80;
const MAX_TITLE_CHARS = 80;
const MAX_TURN_CHARS = 600;
const MAX_ISSUE_CHARS = 600;
const MAX_ISSUES = 20;
const SCRIPT_KEYS = ["title", "turns"] as const;
const TURN_KEYS = ["speaker", "text"] as const;
const CRITIQUE_KEYS = ["issues"] as const;
const ISSUE_KEYS = ["severity", "category", "turn", "quote", "problem", "fix"] as const;
const ISSUE_REQUIRED_KEYS = ["severity", "category", "turn", "problem", "fix"] as const;

const SPEAKERS = ["mira", "theo"] as const satisfies readonly RecapSpeaker[];
const SEVERITIES = ["blocker", "major", "minor"] as const;
const CATEGORIES = [
  "grounding",
  "synthesis",
  "coverage",
  "persona",
  "spoken",
  "pacing",
  "length",
  "ending",
] as const;

type Severity = (typeof SEVERITIES)[number];
type Category = (typeof CATEGORIES)[number];

export type Issue = {
  severity: Severity;
  category: Category;
  turn: number;
  quote?: string;
  problem: string;
  fix: string;
};

const oneOf = <T extends string>(allowed: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (allowed as readonly string[]).includes(value);

const textWithin = (value: unknown, min: number, max: number) =>
  typeof value === "string" && value.trim().length >= min && value.length <= max;

const onlyKeys = (value: Record<string, unknown>, allowed: readonly string[], label: string) =>
  Object.keys(value)
    .filter((key) => !allowed.includes(key))
    .map((key) => `${label} has unknown field "${key}"`);

export const recapWords = (script: RecapScript) =>
  script.turns.reduce((total, turn) => total + wordCount(turn.text), 0);

// Every reply is checked against the schema the provider was asked for.
function scriptErrors(value: unknown): string[] {
  if (!isRecord(value)) return ["script must be an object"];
  const errors = onlyKeys(value, SCRIPT_KEYS, "script");
  if (!textWithin(value.title, 1, MAX_TITLE_CHARS)) {
    errors.push(`title must be 1 to ${MAX_TITLE_CHARS} characters`);
  }
  const turns = value.turns;
  if (!Array.isArray(turns) || turns.length < MIN_TURNS || turns.length > MAX_TURNS) {
    return [...errors, `turns must be ${MIN_TURNS} to ${MAX_TURNS} items`];
  }
  turns.forEach((turn, index) => {
    if (!isRecord(turn)) {
      errors.push(`turn ${index} must be an object`);
      return;
    }
    errors.push(...onlyKeys(turn, TURN_KEYS, `turn ${index}`));
    if (!oneOf(SPEAKERS, turn.speaker)) {
      errors.push(`turn ${index} has an unknown speaker`);
    }
    if (!textWithin(turn.text, 1, MAX_TURN_CHARS)) {
      errors.push(`turn ${index} text must be 1 to ${MAX_TURN_CHARS} characters`);
    }
  });
  const spoken = turns.reduce((total, turn) => total + wordCount(isRecord(turn) ? turn.text : ""), 0);
  if (spoken < MIN_SCRIPT_WORDS || spoken > MAX_SCRIPT_WORDS) {
    errors.push(`script is ${spoken} words; it must be ${MIN_SCRIPT_WORDS} to ${MAX_SCRIPT_WORDS}`);
  }
  return errors;
}

function critiqueErrors(value: unknown): string[] {
  if (!isRecord(value)) return ["critique must be an object"];
  const errors = onlyKeys(value, CRITIQUE_KEYS, "critique");
  if (!Array.isArray(value.issues)) return [...errors, "issues must be an array"];
  if (value.issues.length > MAX_ISSUES) {
    errors.push(`issues must have at most ${MAX_ISSUES} items`);
  }
  value.issues.forEach((issue, index) => {
    if (!isRecord(issue)) {
      errors.push(`issue ${index} must be an object`);
      return;
    }
    errors.push(...onlyKeys(issue, ISSUE_KEYS, `issue ${index}`));
    if (!oneOf(SEVERITIES, issue.severity)) {
      errors.push(`issue ${index} has an unknown severity`);
    }
    if (!oneOf(CATEGORIES, issue.category)) {
      errors.push(`issue ${index} has an unknown category`);
    }
    if (
      typeof issue.turn !== "number" ||
      !Number.isInteger(issue.turn) ||
      issue.turn < 0
    ) {
      errors.push(`issue ${index} turn must be a non-negative integer`);
    }
    if (issue.quote !== undefined && typeof issue.quote !== "string") {
      errors.push(`issue ${index} quote must be a string`);
    }
    if (!textWithin(issue.problem, 1, MAX_ISSUE_CHARS)) {
      errors.push(`issue ${index} problem is missing`);
    }
    if (!textWithin(issue.fix, 1, MAX_ISSUE_CHARS)) {
      errors.push(`issue ${index} fix is missing`);
    }
  });
  return errors;
}

// Structured outputs land as typed values: one checked shape per agent, so no
// caller casts the provider's JSON.
export const checkScript = (value: unknown): Checked<RecapScript> => {
  const errors = scriptErrors(value);
  return errors.length ? { errors } : { value: value as RecapScript };
};

export const checkCritique = (value: unknown): Checked<Issue[]> => {
  const errors = critiqueErrors(value);
  if (errors.length) return { errors };
  return { value: (value as { issues: Issue[] }).issues };
};

// The burrow as the writer sees it: lineage, body, predictions, gaps, sources.
export function recapSnapshot(nodes: Node[]): { text: string; cards: number; omitted: number } {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const lineage = (node: Node) => {
    const titles: string[] = [];
    let current: Node | undefined = node;
    while (current && titles.length < 12) {
      titles.unshift(current.title);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return titles.join(" > ");
  };
  const ordered = [...nodes].sort((left, right) => left.createdAt - right.createdAt);
  const selected = ordered.slice(-MAX_CARDS);
  let omitted = ordered.length - selected.length;
  let remaining = selected.reduce(
    (total, node) => total + wordCount(node.title) + wordCount(node.markdown),
    0,
  );
  while (remaining > MAX_SNAPSHOT_WORDS && selected.length > 1) {
    const dropped = selected.shift()!;
    omitted += 1;
    remaining -= wordCount(dropped.title) + wordCount(dropped.markdown);
  }
  const cards = selected.map((node) =>
    [
      `- [${node.id}] ${node.title} · ${lineage(node)}`,
      node.markdown.trim(),
      node.prediction ? `Prediction: ${node.prediction}` : "",
      node.gap ? `Gap: ${node.gap}` : "",
      node.sources.length ? `Sources: ${node.sources.map((source) => source.title).join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  );
  const text = [
    omitted ? `Omitted ${omitted} older cards to fit the recap budget.` : "",
    ...cards,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { text, cards: selected.length, omitted };
}

// The writer and critic share the rules, so their contracts cannot drift.
export const writerMessages = (
  cards: string,
  script?: RecapScript,
  issues: Issue[] = [],
): ChatMessage[] => [
  { role: "system", content: `${RECAP_WRITER_PROMPT}\n\n${RECAP_RULES}` },
  {
    role: "user",
    content: script
      ? fillPrompt(RECAP_WRITER_REVISION_PROMPT, {
          cards,
          script: JSON.stringify(script),
          issues: JSON.stringify(issues),
        })
      : fillPrompt(RECAP_WRITER_DRAFT_PROMPT, { cards }),
  },
];

export const criticMessages = (cards: string, script: RecapScript): ChatMessage[] => [
  { role: "system", content: `${RECAP_CRITIC_PROMPT}\n\n${RECAP_RULES}` },
  {
    role: "user",
    content: fillPrompt(RECAP_CRITIC_USER_PROMPT, {
      cards,
      script: JSON.stringify(script),
    }),
  },
];

export const SCRIPT_FORMAT = jsonSchemaFormat("recap_script", {
  type: "object",
  additionalProperties: false,
  required: [...SCRIPT_KEYS],
  properties: {
    title: {
      type: "string",
      minLength: 1,
      maxLength: MAX_TITLE_CHARS,
      description: "Concrete subject or conclusion for the recap, at most 80 characters.",
    },
    turns: {
      type: "array",
      minItems: MIN_TURNS,
      maxItems: MAX_TURNS,
      description:
        "The two-host conversation in order. Mira asks the listener's naive question; Theo answers it.",
      items: {
        type: "object",
        additionalProperties: false,
        required: [...TURN_KEYS],
        properties: {
          speaker: {
            type: "string",
            enum: [...SPEAKERS],
            description: "Mira asks. Theo answers. Never the other way around.",
          },
          text: {
            type: "string",
            minLength: 1,
            maxLength: MAX_TURN_CHARS,
            description:
              "One spoken turn. No Markdown, bullets, tables, URLs, code, emoji, or visual references.",
          },
        },
      },
    },
  },
});

export const ISSUES_FORMAT = jsonSchemaFormat("recap_issues", {
  type: "object",
  additionalProperties: false,
  required: [...CRITIQUE_KEYS],
  properties: {
    issues: {
      type: "array",
      maxItems: MAX_ISSUES,
      description:
        "Blockers and majors that must be fixed, plus minor nits. Empty when the script is ready.",
      items: {
        type: "object",
        additionalProperties: false,
        required: [...ISSUE_REQUIRED_KEYS],
        properties: {
          severity: {
            type: "string",
            enum: [...SEVERITIES],
            description: "Minors may ship; blockers and majors must not.",
          },
          category: {
            type: "string",
            enum: [...CATEGORIES],
            description: "Which recap rule failed.",
          },
          turn: {
            type: "integer",
            minimum: 0,
            description:
              "0 when the issue applies to the whole script; otherwise the turn index.",
          },
          quote: {
            type: "string",
            description: "Exact script text the issue points to, when useful.",
          },
          problem: {
            type: "string",
            minLength: 1,
            maxLength: MAX_ISSUE_CHARS,
            description: "One concrete, self-contained statement of what is wrong.",
          },
          fix: {
            type: "string",
            minLength: 1,
            maxLength: MAX_ISSUE_CHARS,
            description: "One concrete change that would fix it.",
          },
        },
      },
    },
  },
});
