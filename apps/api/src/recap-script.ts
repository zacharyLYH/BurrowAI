import type { Node, RecapScript } from "@burrowai/types";
import type { ChatMessage } from "./llm.ts";
import { RECAP_CRITIC_PROMPT, RECAP_RULES, RECAP_WRITER_PROMPT } from "./prompts.ts";

// One writer input caps at 60 cards / 40k words; the rest is named, never
// silently dropped.
const MAX_CARDS = 60;
const MAX_SNAPSHOT_WORDS = 40_000;
const MIN_SCRIPT_WORDS = 650;
const MAX_SCRIPT_WORDS = 900;

export type Issue = {
  severity: "blocker" | "major" | "minor";
  category:
    | "grounding"
    | "synthesis"
    | "coverage"
    | "persona"
    | "spoken"
    | "pacing"
    | "length"
    | "ending";
  turn: number;
  quote?: string;
  problem: string;
  fix: string;
};

const SPEAKERS = ["mira", "theo"] as const;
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const words = (text: unknown) =>
  typeof text === "string" ? (text.trim().match(/\S+/g)?.length ?? 0) : 0;

const textWithin = (value: unknown, min: number, max: number) =>
  typeof value === "string" && value.trim().length >= min && value.length <= max;

const onlyKeys = (value: Record<string, unknown>, allowed: string[], label: string) =>
  Object.keys(value)
    .filter((key) => !allowed.includes(key))
    .map((key) => `${label} has unknown field "${key}"`);

export const recapWords = (script: RecapScript) =>
  script.turns.reduce((total, turn) => total + words(turn.text), 0);

// Every reply is checked against the schema the provider was asked for.
function scriptErrors(value: unknown): string[] {
  if (!isRecord(value)) return ["script must be an object"];
  const errors = onlyKeys(value, ["title", "turns"], "script");
  if (!textWithin(value.title, 1, 80)) errors.push("title must be 1 to 80 characters");
  const turns = value.turns;
  if (!Array.isArray(turns) || turns.length < 8 || turns.length > 80) {
    return [...errors, "turns must be 8 to 80 items"];
  }
  turns.forEach((turn, index) => {
    if (!isRecord(turn)) {
      errors.push(`turn ${index} must be an object`);
      return;
    }
    errors.push(...onlyKeys(turn, ["speaker", "text"], `turn ${index}`));
    if (!SPEAKERS.includes(turn.speaker as (typeof SPEAKERS)[number])) {
      errors.push(`turn ${index} has an unknown speaker`);
    }
    if (!textWithin(turn.text, 1, 600)) {
      errors.push(`turn ${index} text must be 1 to 600 characters`);
    }
  });
  const spoken = turns.reduce((total, turn) => total + words(isRecord(turn) ? turn.text : ""), 0);
  if (spoken < MIN_SCRIPT_WORDS || spoken > MAX_SCRIPT_WORDS) {
    errors.push(`script is ${spoken} words; it must be ${MIN_SCRIPT_WORDS} to ${MAX_SCRIPT_WORDS}`);
  }
  return errors;
}

function critiqueErrors(value: unknown): string[] {
  if (!isRecord(value)) return ["critique must be an object"];
  const errors = onlyKeys(value, ["issues"], "critique");
  if (!Array.isArray(value.issues)) return [...errors, "issues must be an array"];
  if (value.issues.length > 20) errors.push("issues must have at most 20 items");
  value.issues.forEach((issue, index) => {
    if (!isRecord(issue)) {
      errors.push(`issue ${index} must be an object`);
      return;
    }
    errors.push(
      ...onlyKeys(
        issue,
        ["severity", "category", "turn", "quote", "problem", "fix"],
        `issue ${index}`,
      ),
    );
    if (!SEVERITIES.includes(issue.severity as (typeof SEVERITIES)[number])) {
      errors.push(`issue ${index} has an unknown severity`);
    }
    if (!CATEGORIES.includes(issue.category as (typeof CATEGORIES)[number])) {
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
    if (!textWithin(issue.problem, 1, 600)) errors.push(`issue ${index} problem is missing`);
    if (!textWithin(issue.fix, 1, 600)) errors.push(`issue ${index} fix is missing`);
  });
  return errors;
}

// Structured outputs land as typed values: one checked shape per agent, so no
// caller casts the provider's JSON.
export type Checked<T> = { value: T; errors?: undefined } | { value?: undefined; errors: string[] };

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
  const selected =
    ordered.length > MAX_CARDS ? ordered.slice(-MAX_CARDS) : ordered;
  let omitted = ordered.length - selected.length;
  let remaining = selected.reduce(
    (total, node) => total + words(node.title) + words(node.markdown),
    0,
  );
  while (remaining > MAX_SNAPSHOT_WORDS && selected.length > 1) {
    const dropped = selected.shift()!;
    omitted += 1;
    remaining -= words(dropped.title) + words(dropped.markdown);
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
      ? [
          `Cards:\n${cards}`,
          `Current script:\n${JSON.stringify(script)}`,
          issues.length ? `Critic issues:\n${JSON.stringify(issues)}` : "",
          "Return the whole revised script as JSON. No patches.",
        ]
          .filter(Boolean)
          .join("\n\n")
      : `Cards:\n${cards}\n\nReturn the whole script as JSON.`,
  },
];

export const criticMessages = (cards: string, script: RecapScript): ChatMessage[] => [
  { role: "system", content: `${RECAP_CRITIC_PROMPT}\n\n${RECAP_RULES}` },
  { role: "user", content: `Cards:\n${cards}\n\nScript:\n${JSON.stringify(script)}` },
];

const responseFormat = (name: string, schema: Record<string, unknown>) => ({
  type: "json_schema",
  json_schema: { name, strict: true, schema },
});

export const SCRIPT_FORMAT = responseFormat("recap_script", {
  type: "object",
  additionalProperties: false,
  required: ["title", "turns"],
  properties: {
    title: { type: "string", minLength: 1, maxLength: 80 },
    turns: {
      type: "array",
      minItems: 8,
      maxItems: 80,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["speaker", "text"],
        properties: {
          speaker: { type: "string", enum: [...SPEAKERS] },
          text: { type: "string", minLength: 1, maxLength: 600 },
        },
      },
    },
  },
});

export const ISSUES_FORMAT = responseFormat("recap_issues", {
  type: "object",
  additionalProperties: false,
  required: ["issues"],
  properties: {
    issues: {
      type: "array",
      maxItems: 20,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["severity", "category", "turn", "problem", "fix"],
        properties: {
          severity: { type: "string", enum: [...SEVERITIES] },
          category: { type: "string", enum: [...CATEGORIES] },
          turn: { type: "integer", minimum: 0 },
          quote: { type: "string" },
          problem: { type: "string" },
          fix: { type: "string" },
        },
      },
    },
  },
});
