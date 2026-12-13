// Dev-only: run the aligned writer + recency + critic through the real graph,
// then score the delivered body. Reads a DB snapshot; writes JSONL.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  getNode,
  lineageWithAssets,
  listStoredAssets,
  readProviderConfigs,
} from "../src/db.ts";
import { buildGraph, GRAPH_RECURSION_LIMIT, type GraphChunk } from "../src/graph.ts";
import { askTextOf, type PromptContext } from "../src/prompt-builder.ts";
import {
  chatCompletion,
  jsonSchemaFormat,
  parseJsonReply,
  type ChatMessage,
  type ChatReply,
} from "../src/llm.ts";

const USER_ID = process.env.USER_ID ?? "user_local_test";
const OUT_DIR = process.env.OUT_DIR ?? join(process.env.TMPDIR ?? "/tmp", "aligned-eval");
const ROUNDS = Number(process.env.ROUNDS ?? 2);
const MAX_ATTEMPTS = Number(process.env.MAX_ATTEMPTS ?? 4);
const JUDGE_ONLY = process.env.JUDGE_ONLY === "1";

type EvalNode = readonly [id: string, label: string];

const DEFAULT_NODES: EvalNode[] = [
  ["4ec70c81-6b8d-4c0a-ada9-696915826197", "JEPA root"],
  ["ec65e4c0-9ebc-4aa0-b460-9b3a2725a123", "JEPA analogies"],
  ["2526bd22-b7c1-40dd-b3e6-515ca9c80d51", "JEPA encoders"],
  ["0eeafb4e-bba6-4c43-aef6-ea30ae789dae", "Borderland root"],
  ["515b99a6-82fc-461b-822e-8608c67de32c", "Borderland seat"],
  ["4c557381-9cc2-4eb7-bb3f-758e2976241d", "CWV root"],
  ["f11f40be-c0f8-4f6d-bcc5-8ac9ffc2cbc8", "CWV FCP"],
  ["9a98ed55-fdbf-46b3-985e-6c53ebe0befa", "Deadlock root"],
];

const NODES: EvalNode[] = process.env.NODE_IDS
  ? process.env.NODE_IDS.split(",")
      .map((id) => id.trim())
      .filter(Boolean)
      .map((id) => [id, id.slice(0, 8)] as const)
  : DEFAULT_NODES;

const NODE_LIMIT = Number(process.env.NODE_LIMIT ?? NODES.length);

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

const callWithRetry = async (
  config: NonNullable<ReturnType<typeof readProviderConfigs>["model"]>,
  messages: ChatMessage[],
  options: Parameters<typeof chatCompletion>[2],
): Promise<ChatReply> => {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await chatCompletion(config, messages, options);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
};

const graphFor = (
  config: NonNullable<ReturnType<typeof readProviderConfigs>["model"]>,
) =>
  buildGraph({
    model: (messages, options) => callWithRetry(config, messages, options),
    // Controlled voice run: the writer may ask, but there is no research.
    search: async () => "No search results.",
  });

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

const scoreSchema = jsonSchemaFormat("aligned_quality", {
  type: "object",
  additionalProperties: false,
  required: ["meaningfulness", "novice", "llmSmell", "reason"],
  properties: {
    meaningfulness: {
      type: "integer",
      minimum: 1,
      maximum: 5,
      description:
        "1-5. Does the answer teach something concrete and useful? 5 = a clear, transferable model; 1 = empty or generic.",
    },
    novice: {
      type: "integer",
      minimum: 1,
      maximum: 5,
      description:
        "1-5. Could a smart beginner follow it and retell it? 5 = yes, no hidden prerequisites; 1 = assumes too much or loses the reader.",
    },
    llmSmell: {
      type: "integer",
      minimum: 1,
      maximum: 5,
      description:
        "1-5. 5 = no LLM smell: concrete, linear, human. 1 = heavy LLM smell: generic frame, tour of facts, equal-weight list, no concrete referent.",
    },
    reason: {
      type: "string",
      maxLength: 300,
      description: "One sentence naming the deciding evidence.",
    },
  },
});

type Score = {
  meaningfulness: number;
  novice: number;
  llmSmell: number;
  reason: string;
};

type ResultRow = {
  node: string;
  label: string;
  isRoot: boolean;
  round: number;
  body: string;
  bounces: number;
  error: string | null;
};

const readJsonl = <T>(path: string): T[] =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);

const judgePrompt = `You are a blind writing judge. Score one answer for a smart beginner.

Do not reward length. Do not penalize length if it is doing real teaching work.
Judge only three things:
- meaningfulness: did it teach a concrete, useful idea?
- novice: could a smart beginner follow it and retell it?
- llmSmell: is it free of generic frames, tours of facts, equal-weight lists, and
  talking without a concrete referent? 5 means no smell; 1 means heavy smell.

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
  answer: string,
): Promise<Score> => {
  const messages: ChatMessage[] = [
    { role: "system", content: judgePrompt },
    {
      role: "user",
      content: `Question:\n${question}\n\n<answer>\n${answer}\n</answer>`,
    },
  ];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const reply = await callWithRetry(config, messages, {
      purpose: "review",
      responseFormat: scoreSchema,
    });
    const parsed = parseJsonReply<Score>(reply.content);
    if (parsed) return parsed;
  }
  throw new Error("Judge returned invalid JSON");
};

const runOne = async (
  graph: ReturnType<typeof graphFor>,
  context: PromptContext,
  nodeId: string,
) => {
  let body = "";
  let progress = 0;
  let error = "";
  try {
    const chunks = await graph.stream(
      {
        promptContext: context,
        sessionId: nodeId,
        attachedAssetUrls: [],
      },
      { streamMode: "custom", recursionLimit: GRAPH_RECURSION_LIMIT },
    );
    for await (const chunk of chunks as AsyncIterable<GraphChunk>) {
      if (chunk.type === "token") body += chunk.text;
      if (chunk.type === "progress" && /Revising|Rethinking/.test(chunk.line)) progress += 1;
    }
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
  }
  return { body: body.trim(), bounces: progress, error };
};

const summarize = (runs: number, scores: Score[]) => {
  const average = (key: keyof Score) =>
    Number(
      (
        scores.reduce((sum, score) => sum + Number(score[key]), 0) /
        (scores.length || 1)
      ).toFixed(2),
    );
  return {
    runs,
    judged: scores.length,
    meaningfulness: average("meaningfulness"),
    novice: average("novice"),
    llmSmell: average("llmSmell"),
  };
};

const main = async () => {
  mkdirSync(OUT_DIR, { recursive: true });
  const resultsPath = join(OUT_DIR, "results.jsonl");
  const scoresPath = join(OUT_DIR, JUDGE_ONLY ? "scores-fair.jsonl" : "scores.jsonl");
  if (!JUDGE_ONLY) writeFileSync(resultsPath, "");
  writeFileSync(scoresPath, "");

  const config = readProviderConfigs(USER_ID).model;
  if (!config) throw new Error("Model not configured");

  if (JUDGE_ONLY) {
    const rows = readJsonl<ResultRow>(resultsPath);
    const scores: Score[] = [];
    for (const row of rows) {
      if (!row.body) continue;
      const judged = await judge(config, questionOf(contextFor(row.node)), row.body);
      scores.push(judged);
      appendFileSync(
        scoresPath,
        `${JSON.stringify({
          node: row.node,
          label: row.label,
          round: row.round,
          ...judged,
        })}\n`,
      );
      console.log(
        `judge r${row.round} ${row.label} meaningful=${judged.meaningfulness} novice=${judged.novice} smell=${judged.llmSmell}`,
      );
    }
    const summary = summarize(rows.length, scores);
    writeFileSync(join(OUT_DIR, "summary-fair.json"), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  const graph = graphFor(config);
  console.log(`model=${config.model} rounds=${ROUNDS} nodes=${NODES.length} out=${OUT_DIR}`);

  const contexts = NODES.slice(0, NODE_LIMIT).map(([id, label]) => ({
    id,
    label,
    context: contextFor(id),
  }));
  const scores: Score[] = [];

  for (let round = 1; round <= ROUNDS; round++) {
    for (const entry of contexts) {
      const result = await runOne(graph, entry.context, entry.id);
      appendFileSync(
        resultsPath,
        `${JSON.stringify({
          node: entry.id,
          label: entry.label,
          isRoot: entry.context.isRoot,
          round,
          body: result.body,
          bounces: result.bounces,
          error: result.error || null,
        })}\n`,
      );
      console.log(
        `run r${round} ${entry.label} ${result.body.length}c bounces=${result.bounces}${result.error ? ` ERROR ${result.error}` : ""}`,
      );
      if (!result.body) continue;
      try {
        const judged = await judge(config, questionOf(entry.context), result.body);
        scores.push(judged);
        appendFileSync(
          scoresPath,
          `${JSON.stringify({
            node: entry.id,
            label: entry.label,
            round,
            ...judged,
          })}\n`,
        );
        console.log(
          `judge r${round} ${entry.label} meaningful=${judged.meaningfulness} novice=${judged.novice} smell=${judged.llmSmell}`,
        );
      } catch (error) {
        appendFileSync(
          scoresPath,
          `${JSON.stringify({
            node: entry.id,
            label: entry.label,
            round,
            error: error instanceof Error ? error.message : String(error),
          })}\n`,
        );
        console.log(`judge r${round} ${entry.label} FAILED`);
      }
    }
  }

  const summary = summarize(readJsonl<ResultRow>(resultsPath).length, scores);
  writeFileSync(join(OUT_DIR, "summary.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
};

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
