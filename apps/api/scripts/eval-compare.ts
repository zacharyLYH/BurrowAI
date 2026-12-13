// Dev-only: pairwise-judge an aligned run against the stored baseline card.
// Reads OUT_DIR/results.jsonl from eval-aligned.ts.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  getNode,
  lineageWithAssets,
  listStoredAssets,
  readProviderConfigs,
} from "../src/db.ts";
import { askTextOf, type PromptContext } from "../src/prompt-builder.ts";
import {
  chatCompletion,
  jsonSchemaFormat,
  parseJsonReply,
  type ChatMessage,
} from "../src/llm.ts";

const USER_ID = process.env.USER_ID ?? "user_local_test";
const OUT_DIR = process.env.OUT_DIR ?? join(process.env.TMPDIR ?? "/tmp", "aligned-eval");

type ResultRow = {
  node: string;
  label: string;
  isRoot: boolean;
  round: number;
  body: string;
  bounces: number;
  error: string | null;
};

type Pair = { A: number; B: number };
type Comparison = {
  winner: "A" | "B" | "tie";
  confidence: number;
  scores: Record<"meaningfulness" | "novice" | "llmSmell", Pair>;
  reason: string;
};

const readJsonl = <T>(path: string): T[] =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);

const contextFor = (nodeId: string): PromptContext => {
  const node = getNode(USER_ID, nodeId);
  if (!node) throw new Error(`Missing node ${nodeId}`);
  return {
    ancestors: node.parentId ? lineageWithAssets(USER_ID, node.parentId) : [],
    current: {
      origin: node.origin,
      markdown: node.markdown,
      assets: listStoredAssets(USER_ID, node.id),
    },
    isRoot: node.parentId === null,
  };
};

const questionOf = (context: PromptContext) => {
  const { origin } = context.current;
  const previous = context.ancestors.at(-1);
  return [
    previous ? `Earlier question:\n${askTextOf(previous.origin)}` : "",
    previous?.markdown.trim()
      ? `Earlier answer (excerpt):\n${previous.markdown.trim().slice(0, 600)}`
      : "",
    origin.selectedText?.trim() ? `Quoted:\n> ${origin.selectedText.trim()}` : "",
    askTextOf(origin),
    origin.preset ? `Preset: ${origin.preset.label} — ${origin.preset.instruction}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
};

const pairSchema = {
  type: "object",
  additionalProperties: false,
  required: ["A", "B"],
  properties: {
    A: { type: "integer", minimum: 1, maximum: 5, description: "Score for answer A." },
    B: { type: "integer", minimum: 1, maximum: 5, description: "Score for answer B." },
  },
};

const comparisonSchema = jsonSchemaFormat("voice_comparison", {
  type: "object",
  additionalProperties: false,
  required: ["winner", "confidence", "scores", "reason"],
  properties: {
    winner: {
      type: "string",
      enum: ["A", "B", "tie"],
      description: "Which answer better teaches a smart beginner.",
    },
    confidence: {
      type: "integer",
      minimum: 1,
      maximum: 5,
      description: "Confidence in the choice, 1-5.",
    },
    scores: {
      type: "object",
      additionalProperties: false,
      required: ["meaningfulness", "novice", "llmSmell"],
      description: "Independent 1-5 scores for each answer on each dimension.",
      properties: {
        meaningfulness: {
          ...pairSchema,
          description: "Did it teach a concrete, useful idea?",
        },
        novice: {
          ...pairSchema,
          description: "Could a smart beginner follow it and retell it?",
        },
        llmSmell: {
          ...pairSchema,
          description: "5 = clean, 1 = heavy LLM smell.",
        },
      },
    },
    reason: {
      type: "string",
      maxLength: 300,
      description: "One sentence naming the deciding difference.",
    },
  },
});

const judgePrompt = `You are a blind writing judge. Two answers answer the same question.
Both are factually plausible; judge voice and teaching only.

Pick the answer that better teaches a smart beginner.

Rubric:
- meaningfulness: did it teach a concrete, useful idea?
- novice: could a smart beginner follow it and retell it?
- llmSmell: is it free of generic frames, tours of facts, equal-weight lists, and
  talking without a concrete referent? 5 means clean; 1 means heavy smell.

Do not reward length. Do not penalize length if it is doing real teaching work.
Do not count these as LLM smell:
- a sharp reader's question, including a deeper paradox, when it is answered;
- a short numbered sequence when the idea is a process;
- bold, headers, or bullets that organize real content.

Count these as LLM smell:
- a generic "Have you ever wondered..." or a Socratic quiz;
- a decorative three-part rhythm that adds no information;
- a tour of equally weighted facts with no concrete referent;
- polished framing that says nothing concrete;
- a closing summary instead of a concrete test or consequence.

Return JSON only.`;

const judge = async (
  config: NonNullable<ReturnType<typeof readProviderConfigs>["model"]>,
  question: string,
  a: string,
  b: string,
): Promise<Comparison> => {
  const messages: ChatMessage[] = [
    { role: "system", content: judgePrompt },
    {
      role: "user",
      content: `Question:\n${question}\n\n<A>\n${a}\n</A>\n\n<B>\n${b}\n</B>`,
    },
  ];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const reply = await chatCompletion(config, messages, {
      purpose: "review",
      responseFormat: comparisonSchema,
    });
    const parsed = parseJsonReply<Comparison>(reply.content);
    if (parsed) return parsed;
  }
  throw new Error("Judge returned invalid JSON");
};

const main = async () => {
  const config = readProviderConfigs(USER_ID).model;
  if (!config) throw new Error("Model not configured");

  const rows = readJsonl<ResultRow>(join(OUT_DIR, "results.jsonl"));
  const comparisonsPath = join(OUT_DIR, "comparisons.jsonl");
  writeFileSync(comparisonsPath, "");

  let newWins = 0;
  let baselineWins = 0;
  let ties = 0;
  let judged = 0;
  let failures = 0;
  let bounces = 0;
  const sums = {
    new: { meaningfulness: 0, novice: 0, llmSmell: 0 },
    baseline: { meaningfulness: 0, novice: 0, llmSmell: 0 },
  };

  for (const [index, row] of rows.entries()) {
    bounces += row.bounces;
    if (row.error || !row.body) {
      failures += 1;
      continue;
    }
    const context = contextFor(row.node);
    const baseline = context.current.markdown.trim();
    if (!baseline) {
      failures += 1;
      continue;
    }
    const swap = index % 2 === 1;
    const a = swap ? row.body : baseline;
    const b = swap ? baseline : row.body;
    try {
      const result = await judge(config, questionOf(context), a, b);
      judged += 1;
      const aIsNew = swap;
      const winner =
        result.winner === "tie"
          ? "tie"
          : result.winner === "A"
            ? aIsNew
              ? "new"
              : "baseline"
            : aIsNew
              ? "baseline"
              : "new";
      if (winner === "new") newWins += 1;
      else if (winner === "baseline") baselineWins += 1;
      else ties += 1;

      for (const key of ["meaningfulness", "novice", "llmSmell"] as const) {
        const pair = result.scores[key];
        sums.new[key] += aIsNew ? pair.A : pair.B;
        sums.baseline[key] += aIsNew ? pair.B : pair.A;
      }

      appendFileSync(
        comparisonsPath,
        `${JSON.stringify({
          node: row.node,
          label: row.label,
          round: row.round,
          bounces: row.bounces,
          swap,
          winner,
          result,
        })}\n`,
      );
      console.log(
        `compare ${row.label} r${row.round} -> ${winner} (bounces=${row.bounces})`,
      );
    } catch (error) {
      failures += 1;
      console.log(
        `compare ${row.label} FAILED ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const average = (side: "new" | "baseline", key: keyof (typeof sums.new)) =>
    Number((sums[side][key] / (judged || 1)).toFixed(2));
  const summary = {
    runs: rows.length,
    judged,
    failures,
    bounces,
    averageBounces: Number((bounces / (rows.length || 1)).toFixed(2)),
    newWins,
    baselineWins,
    ties,
    winRate: Number((newWins / (newWins + baselineWins || 1)).toFixed(2)),
    new: {
      meaningfulness: average("new", "meaningfulness"),
      novice: average("new", "novice"),
      llmSmell: average("new", "llmSmell"),
    },
    baseline: {
      meaningfulness: average("baseline", "meaningfulness"),
      novice: average("baseline", "novice"),
      llmSmell: average("baseline", "llmSmell"),
    },
  };
  writeFileSync(join(OUT_DIR, "comparison-summary.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
};

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
