import type { Event, Meta, Node } from "../../../packages/types/src/types.ts";
import { assetManifest } from "./assets.ts";
import { lineage, listAssets, putNode } from "./db.ts";
import { buildGraph, type GraphChunk } from "./graph.ts";
import type { ChatMessage } from "./llm.ts";
import { GAP_PROMPT } from "./prompts.ts";
import { agentProviders } from "./provider.ts";
import { notifyCompletion } from "./push.ts";

// View-layer pacing so tokens land one at a time like a real stream.
const TOKEN_PACE_MS = Number(process.env.TOKEN_PACE_MS ?? 18);
// Eight minutes per run, search included; the graph enforces its own call limits.
const RUN_TIMEOUT_MS = Number(process.env.RUN_TIMEOUT_MS ?? 480_000);
// Keeps the lineage under a model's context window. Deterministic, tail first.
const MAX_CONTEXT_CHARS = 24_000;

const clip = (text: string) =>
  text.length > MAX_CONTEXT_CHARS
    ? `…earlier context trimmed…\n${text.slice(-MAX_CONTEXT_CHARS)}`
    : text;

const gapMessages = (node: Node, answer: string): ChatMessage[] => [
  { role: "system", content: "You explain the gap between a prediction and an answer." },
  {
    role: "user",
    content: GAP_PROMPT.replaceAll("{{question}}", () => node.origin.question || node.title)
      .replaceAll("{{answer}}", () => answer)
      .replaceAll("{{prediction}}", () => node.prediction ?? ""),
  },
];

type Subscriber = (event: Event) => Promise<void>;

export type Run = {
  userId: string;
  nodeId: string;
  abort: AbortController;
  subscribers: Set<Subscriber>;
  done: Promise<void>;
};

// A run lives here, not in the request, so a refresh can reattach to it.
const activeRuns = new Map<string, Run>();

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : "Failed");

const save = (userId: string, node: Node, patch: Partial<Node>) => {
  putNode(userId, { ...node, ...patch, updatedAt: Date.now() });
};

async function broadcast(run: Run, event: Event) {
  for (const subscriber of run.subscribers) await subscriber(event);
}

async function execute(run: Run, node: Node, ask: string) {
  const timer = setTimeout(() => run.abort.abort("timeout"), RUN_TIMEOUT_MS);
  let meta: Meta = {
    title: node.title,
    sources: [],
    followups: [],
    attachments: node.attachments,
  };
  let answer = "";
  let gap = "";

  const ensureActive = () => {
    if (run.abort.signal.aborted) throw run.abort.signal.reason;
  };

  const emitPaced = async (event: Event) => {
    await broadcast(run, event);
    await new Promise((resolve) => setTimeout(resolve, TOKEN_PACE_MS));
  };

  const settle = (status: Node["status"], error: string) => {
    const storedGap = gap.trim();
    save(run.userId, node, {
      ...meta,
      markdown: answer,
      ...(storedGap ? { gap: storedGap } : {}),
      status,
      error,
    });
  };

  try {
    // The first event carries the stored row, so the client never guesses at
    // placement, title or defaults.
    await broadcast(run, { nodeId: node.id, type: "node.pending", node });

    const providers = agentProviders(run.userId, node.id);
    const graph = buildGraph(providers);
    // One stable session per turn: retries and the gap step reuse its cache.
    const sessionId = node.id;
    const events = await graph.stream(
      {
        ask,
        sessionId,
        lineage: node.parentId ? clip(lineage(run.userId, node.parentId)) : "",
        attachments: node.attachments,
        assets: assetManifest(listAssets(run.userId, node.id)),
      },
      { streamMode: "custom", signal: run.abort.signal },
    );

    for await (const chunk of events as AsyncIterable<GraphChunk>) {
      // The graph can finish producing before we finish pacing tokens; abort here
      // too, so stop and timeout still cut the visible stream.
      ensureActive();
      if (chunk.type === "meta") {
        meta = {
          title: chunk.title,
          sources: chunk.sources,
          followups: chunk.followups,
          attachments: chunk.attachments,
        };
        await broadcast(run, { nodeId: node.id, type: "node.meta", ...meta });
      } else if (chunk.type === "progress") {
        await broadcast(run, { nodeId: node.id, type: "node.progress", line: chunk.line });
      } else {
        answer += chunk.text;
        await emitPaced({ nodeId: node.id, type: "node.token", text: chunk.text });
      }
    }

    // An answer with no text is a failed run, not an empty card: retry is the
    // only way forward, and the stored meta (title, sources) is kept.
    if (!answer.trim()) throw new Error("Empty answer");

    if (node.prediction) {
      const reply = await providers.model(gapMessages(node, answer), {
        sessionId,
        signal: run.abort.signal,
      });
      const text = reply.content.trim();
      if (!text) throw new Error("Empty gap explanation");
      for (const token of text.match(/\S+\s*/g) ?? []) {
        ensureActive();
        gap += token;
        await emitPaced({ nodeId: node.id, type: "node.gap.token", text: token });
      }
    }

    settle("answered", "");
    void notifyCompletion(run.userId, node.burrowId, node.id).catch(() => undefined);
  } catch (cause) {
    const why = run.abort.signal.reason;
    const status = why === "cancel" ? "stopped" : "failed";
    const error = why === "cancel" ? "" : why === "timeout" ? "Timed out" : reasonOf(cause);
    settle(status, error);
  } finally {
    clearTimeout(timer);
    if (activeRuns.get(node.id) === run) activeRuns.delete(node.id);
  }
}

export function startRun(userId: string, node: Node, ask: string): Run {
  const run: Run = {
    userId,
    nodeId: node.id,
    abort: new AbortController(),
    subscribers: new Set(),
    done: Promise.resolve(),
  };
  activeRuns.set(node.id, run);
  // Let the starter subscribe before the first event is emitted.
  run.done = Promise.resolve().then(() => execute(run, node, ask));
  return run;
}

export const getRun = (userId: string, nodeId: string) => {
  const run = activeRuns.get(nodeId);
  return run?.userId === userId ? run : undefined;
};

export function subscribe(run: Run, subscriber: Subscriber) {
  run.subscribers.add(subscriber);
  return () => {
    run.subscribers.delete(subscriber);
  };
}

export function cancelRun(userId: string, nodeId: string) {
  const run = getRun(userId, nodeId);
  if (run) run.abort.abort("cancel");
}
