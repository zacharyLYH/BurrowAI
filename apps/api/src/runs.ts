import { originKind, type Event, type Meta, type Node } from "@burrowai/types";
import { getNode, lineageWithAssets, listStoredAssets, putNode } from "./db.ts";
import { buildGraph, type AgentProviders, type GraphChunk } from "./graph.ts";
import { errorFields, log, step } from "./log.ts";
import { buildRequest, type PromptContext } from "./prompt.ts";
import { providersForCard } from "./provider.ts";
import { notifyCompletion, notifyFailure } from "./push.ts";

// View-layer pacing so tokens land one at a time like a real stream.
const TOKEN_PACE_MS = Number(process.env.TOKEN_PACE_MS ?? 18);
// Eight minutes per run, search included; the graph enforces its own call limits.
const RUN_TIMEOUT_MS = Number(process.env.RUN_TIMEOUT_MS ?? 480_000);
type Subscriber = (event: Event) => Promise<void>;

export type Run = {
  userId: string;
  email: string;
  nodeId: string;
  burrowId: string;
  abort: AbortController;
  subscribers: Set<Subscriber>;
  done: Promise<void>;
};

// A run lives here, not in the request, so a refresh can reattach to it.
const activeRuns = new Map<string, Run>();

const failureReason = (error: unknown) =>
  error instanceof Error ? error.message : "Failed";

const saveCardPatch = (userId: string, node: Node, cardPatch: Partial<Node>) => {
  try {
    putNode(userId, { ...node, ...cardPatch, updatedAt: Date.now() });
  } catch (saveError) {
    // A burrow deleted mid-run is the expected case; anything else would lose
    // the whole answer, so it must not vanish without a line in the log.
    log("run.save.failed", {
      user: userId,
      node: node.id,
      error: failureReason(saveError),
    });
  }
};

async function broadcast(run: Run, event: Event) {
  for (const subscriber of run.subscribers) await subscriber(event);
}

async function execute(run: Run, node: Node) {
  const started = Date.now();
  const tags = { email: run.email, burrow: node.burrowId, node: node.id };
  const { signal } = run.abort;
  const timer = setTimeout(() => run.abort.abort("timeout"), RUN_TIMEOUT_MS);
  let meta: Meta = {
    title: node.title,
    sources: [],
    followups: [],
    attachments: node.attachments,
  };
  let answer = "";
  let gap = "";
  // The first prompt and the last answer's completion define lineage size.
  let promptTokens: number | undefined;
  let completionTokens: number | undefined;
  let calls = 0;
  let ctxTokens: number | undefined;
  let outcome: { status: Node["status"]; error: string } = { status: "failed", error: "" };

  const emitPaced = async (event: Event) => {
    await broadcast(run, event);
    await new Promise((resolve) => setTimeout(resolve, TOKEN_PACE_MS));
  };

  // A generated title belongs to the card only while the row still carries the
  // title the run started with; a rename typed mid-run wins.
  const settledTitle = (liveCard: Node, generatedTitle: string) =>
    liveCard.title !== node.title ? liveCard.title : generatedTitle;

  // One exit for both outcomes. Base the write on the live row, not the
  // run-start node: a card may have been dragged or resized while it streamed,
  // and the run owns only its own fields.
  const finish = (cause?: unknown) => {
    const why = signal.reason;
    const status = !cause ? "answered" : why === "cancel" ? "stopped" : "failed";
    const error =
      !cause || why === "cancel" ? "" : why === "timeout" ? "Timed out" : failureReason(cause);
    outcome = { status, error };
    const storedGap = gap.trim();
    const liveCard = getNode(run.userId, node.id) ?? node;
    saveCardPatch(run.userId, liveCard, {
      ...meta,
      title: settledTitle(liveCard, meta.title),
      markdown: answer,
      ...(storedGap ? { gap: storedGap } : {}),
      ctxTokens,
      status,
      error,
    });
  };

  // One terminal notification per run. A success never becomes a failure push
  // even if something throws after the card is saved.
  let notified = false;
  const notify = (kind: "completion" | "failure") => {
    if (notified) return;
    notified = true;
    const notification =
      kind === "completion"
        ? notifyCompletion(run.userId, node.burrowId, node.id)
        : notifyFailure(run.userId, node.burrowId, node.id);
    void notification.catch((pushError) =>
      log("push.notify.failed", {
        node: node.id,
        outcome: kind,
        error: failureReason(pushError),
      }),
    );
  };

  try {
    // The first event carries the stored row, so the client never guesses at
    // placement, title or defaults.
    await broadcast(run, { nodeId: node.id, type: "node.pending", node });
    log("run.start", {
      ...tags,
      parent: node.parentId ?? "root",
      kind: originKind(node.origin),
      prediction: Boolean(node.prediction),
      attachments: node.attachments.length,
    });

    const { model: complete, search, asset, summary } = providersForCard(run.userId, node.id);
    log("run.provider", {
      ...tags,
      modelHost: summary.model.host,
      modelName: summary.model.name,
      searchHost: summary.search?.host,
      searchName: summary.search?.name,
    });
    const providers: AgentProviders = {
      model: async (messages, options) => {
        const at = Date.now();
        const call = ++calls;
        try {
          const reply = await complete(messages, options);
          // First prompt is the full lineage; the last call before meta is the answer.
          if (call === 1) promptTokens = reply.usage?.promptTokens;
          completionTokens = reply.usage?.completionTokens;
          log("model.call", {
            ...tags,
            call,
            purpose: options?.purpose,
            model: summary.model.name,
            modelHost: summary.model.host,
            ms: Date.now() - at,
            tools: options?.tools?.length ?? 0,
            prompt: reply.usage?.promptTokens,
            completion: reply.usage?.completionTokens,
            toolCalls: reply.toolCalls.length,
            finish: reply.finishReason,
          });
          return reply;
        } catch (error) {
          log("model.call.failed", {
            ...tags,
            call,
            purpose: options?.purpose,
            model: summary.model.name,
            modelHost: summary.model.host,
            ms: Date.now() - at,
            ...errorFields(error),
          });
          throw error;
        }
      },
      ...(search
        ? {
            search: (query: string, signal?: AbortSignal) => {
              const kind = URL.canParse(query) ? "url" : "query";
              const host = kind === "url" ? new URL(query).hostname : undefined;
              return step(
                "search.call",
                { ...tags, query, kind, host },
                () => search(query, signal),
                (text) => ({ chars: text.length }),
              );
            },
          }
        : {}),
      ...(asset
        ? {
            asset: (url: string, signal?: AbortSignal) =>
              step("asset.fetch", { ...tags, url }, () => asset(url, signal)),
          }
        : {}),
    };
    const graph = buildGraph(providers);
    // One stable session per turn: retries and the gap step reuse its cache.
    const sessionId = node.id;
    // Ancestors carry metadata only; the current node carries image bytes, which
    // live in this request and are never written back to markdown.
    const context: PromptContext = {
      ancestors: node.parentId ? lineageWithAssets(run.userId, node.parentId) : [],
      current: {
        origin: node.origin,
        markdown: node.markdown,
        assets: listStoredAssets(run.userId, node.id),
      },
      isRoot: node.parentId === null,
    };
    const events = await graph.stream(
      {
        context,
        fallbackTitle: node.title,
        sessionId,
        attachments: node.attachments,
      },
      { streamMode: "custom", signal: run.abort.signal },
    );

    for await (const chunk of events as AsyncIterable<GraphChunk>) {
      // The graph can finish producing before we finish pacing tokens; abort here
      // too, so stop and timeout still cut the visible stream.
      signal.throwIfAborted();
      if (chunk.type === "meta") {
        // Answer calls are done; ctx freezes here so the later gap call cannot shift it.
        ctxTokens =
          promptTokens !== undefined && completionTokens !== undefined
            ? promptTokens + completionTokens
            : undefined;
        const liveCard = getNode(run.userId, node.id);
        meta = {
          title: liveCard ? settledTitle(liveCard, chunk.title) : chunk.title,
          sources: chunk.sources,
          followups: chunk.followups,
          attachments: chunk.attachments,
          ...(ctxTokens !== undefined ? { ctxTokens } : {}),
        };
        await broadcast(run, { nodeId: node.id, type: "node.meta", ...meta });
      } else if (chunk.type === "progress") {
        log("run.progress", { ...tags, line: chunk.line });
        await broadcast(run, { nodeId: node.id, type: "node.progress", line: chunk.line });
      } else if (chunk.type === "log") {
        log(chunk.event, { ...tags, ...chunk.fields });
      } else {
        answer += chunk.text;
        await emitPaced({ nodeId: node.id, type: "node.token", text: chunk.text });
      }
    }

    // An answer with no text is a failed run, not an empty card: retry is the
    // only way forward, and the stored meta (title, sources) is kept.
    if (!answer.trim()) throw new Error("Empty answer");

    if (node.prediction) {
      const request = buildRequest({
        kind: "gap",
        question: node.origin.question || node.title,
        answer,
        prediction: node.prediction,
      });
      const reply = await providers.model(request.messages, {
        sessionId,
        signal: run.abort.signal,
        purpose: "gap",
      });
      const gapText = reply.content.trim();
      if (!gapText) throw new Error("Empty gap explanation");
      for (const token of gapText.match(/\S+\s*/g) ?? []) {
        signal.throwIfAborted();
        gap += token;
        await emitPaced({ nodeId: node.id, type: "node.gap.token", text: token });
      }
    }

    finish();
    notify("completion");
  } catch (cause) {
    finish(cause);
    if (outcome.status === "failed") notify("failure");
  } finally {
    clearTimeout(timer);
    if (activeRuns.get(node.id) === run) activeRuns.delete(node.id);
    log("run.done", {
      ...tags,
      status: outcome.status,
      ms: Date.now() - started,
      calls,
      ctx: ctxTokens,
      chars: answer.length,
      sources: meta.sources.length,
      followups: meta.followups.length,
      reason:
        typeof signal.reason === "string"
          ? signal.reason
          : signal.reason instanceof Error
            ? signal.reason.message
            : undefined,
      error: outcome.error,
    });
  }
}

export function startRun(userId: string, email: string, node: Node): Run {
  const run: Run = {
    userId,
    email,
    nodeId: node.id,
    burrowId: node.burrowId,
    abort: new AbortController(),
    subscribers: new Set(),
    done: Promise.resolve(),
  };
  activeRuns.set(node.id, run);
  // Let the starter subscribe before the first event is emitted.
  run.done = Promise.resolve().then(() => execute(run, node));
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

// A deleted burrow must not keep spending model calls on cards nobody can see.
export function cancelBurrow(userId: string, burrowId: string) {
  for (const run of activeRuns.values()) {
    if (run.userId === userId && run.burrowId === burrowId) run.abort.abort("cancel");
  }
}
