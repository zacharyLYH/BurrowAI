import { originKind, type Event, type Meta, type Node } from "@burrowai/types";
import {
  getBurrow,
  getNode,
  lineageWithAssets,
  listStoredAssets,
  patchBurrow,
  putNode,
  readPageCache,
  writePageCache,
} from "./db.ts";
import {
  buildGraph,
  GRAPH_RECURSION_LIMIT,
  type AgentProviders,
  type GraphChunk,
} from "./graph.ts";
import { askTextOf, buildGapRequest, type PromptContext } from "./prompt-builder.ts";
import { PROMPT_HASH, PROMPT_VERSION } from "./prompts.ts";
import { providersForCard } from "./provider.ts";
import { notify } from "./push.ts";
import { failureReason, streamTokensOf } from "./text.ts";
import { trace, type Trace } from "./trace.ts";

// View-layer pacing so tokens land one at a time like a real stream.
const TOKEN_PACE_MS = Number(process.env.TOKEN_PACE_MS ?? 18);
// Thirty minutes per run, six bounces included; the graph enforces its own limits.
const RUN_TIMEOUT_MS = Number(process.env.RUN_TIMEOUT_MS ?? 1_800_000);
// A page read by URL can be reused inside its burrow for a day. Tiny provider
// errors and oversized pages stay out of the durable cache.
const PAGE_CACHE_TTL_MS = Number(process.env.PAGE_CACHE_TTL_MS ?? 86_400_000);
const PAGE_CACHE_MIN_CHARS = 200;
const PAGE_CACHE_MAX_CHARS = Number(process.env.PAGE_CACHE_MAX_CHARS ?? 512_000);
type Subscriber = (event: Event) => Promise<void>;

// A settled card's status, as the trace records it.
const TRACE_STATUS_BY_CARD = { answered: "ok", stopped: "cancelled", failed: "error" } as const;
type SettledCardStatus = keyof typeof TRACE_STATUS_BY_CARD;

export type Run = {
  userId: string;
  email: string;
  nodeId: string;
  burrowId: string;
  abort: AbortController;
  subscribers: Set<Subscriber>;
  done: Promise<void>;
  trace: Trace;
};

// A run lives here, not in the request, so a refresh can reattach to it.
const activeAnswerRuns = new Map<string, Run>();

const saveCardPatch = (userId: string, node: Node, cardPatch: Partial<Node>) => {
  try {
    putNode(userId, { ...node, ...cardPatch, updatedAt: Date.now() });
  } catch (saveError) {
    // A burrow deleted mid-run is the expected case; anything else would lose
    // the whole answer, so it must not vanish without a trace event.
    trace.event("run.save.failed", { error: failureReason(saveError) });
  }
};

// A new burrow wears its root's generated title. A manual rename (the stored
// title no longer matches the card) or a collision keeps the name it has.
const renameBurrowToRoot = (userId: string, node: Node, generatedTitle: string) => {
  const trimmedTitle = generatedTitle.trim();
  if (!trimmedTitle || getBurrow(userId, node.burrowId)?.burrow.title !== node.title) return null;
  try {
    return patchBurrow(userId, node.burrowId, { title: trimmedTitle })?.title ?? null;
  } catch {
    // Titles are unique per owner; an automatic rename never fails a run.
    return null;
  }
};

async function broadcastToSubscribers(run: Run, event: Event) {
  for (const subscriber of run.subscribers) await subscriber(event);
}

// Counters owned by one run: how many calls it made and the two usage readings
// that define its lineage size.
type RunMetrics = {
  modelCalls: number;
  firstPromptTokens?: number;
  lastCompletionTokens?: number;
};

// Lineage size: the first prompt plus the last answer call's completion.
const lineageTokenCount = (metrics: RunMetrics) =>
  metrics.firstPromptTokens !== undefined && metrics.lastCompletionTokens !== undefined
    ? metrics.firstPromptTokens + metrics.lastCompletionTokens
    : undefined;

// The graph's only view of the outside world, wrapped so every call is traced
// and every usage reading lands on the run's metrics.
function createAgentProviders(run: Run, node: Node, metrics: RunMetrics): AgentProviders {
  const {
    model: callModel,
    search: runSearch,
    asset: fetchAsset,
    summary: providerSummary,
  } = providersForCard(run.userId, node.id);
  run.trace.set({
    model: providerSummary.model.name,
    modelHost: providerSummary.model.host,
    promptVersion: PROMPT_VERSION,
    promptHash: PROMPT_HASH,
    searchHost: providerSummary.search?.host ?? null,
    searchName: providerSummary.search?.name ?? null,
  });

  return {
    pages: {
      // Checked at the URL tool call, not loaded into the prompt up front.
      read: (url) => readPageCache(node.burrowId, url, Date.now() - PAGE_CACHE_TTL_MS),
      write: (url, text, fetchedAt) => {
        if (text.length < PAGE_CACHE_MIN_CHARS || text.length > PAGE_CACHE_MAX_CHARS) return;
        writePageCache(
          node.burrowId,
          url,
          text,
          fetchedAt,
          Date.now() - PAGE_CACHE_TTL_MS,
        );
      },
    },
    model: async (messages, options) => {
      metrics.modelCalls += 1;
      const purpose = options?.purpose ?? "answer";
      const modelReply = await trace.traced(
        "model.call",
        {
          purpose,
          model: providerSummary.model.name,
          host: providerSummary.model.host,
          tools: options?.tools?.length ?? 0,
        },
        () => callModel(messages, options),
        (replyValue) => ({
          finish: replyValue.finishReason ?? null,
          reasoning: replyValue.reasoning.length,
          prompt: replyValue.usage?.promptTokens ?? null,
          completion: replyValue.usage?.completionTokens ?? null,
          cached: replyValue.usage?.cachedTokens ?? null,
          cacheWrite: replyValue.usage?.cacheWriteTokens ?? null,
          toolCalls: replyValue.toolCalls.length,
        }),
      );
      // The first prompt is the full lineage; the last answer call completes it.
      // Review and gap calls are not part of the answer's size.
      if (metrics.modelCalls === 1) metrics.firstPromptTokens = modelReply.usage?.promptTokens;
      if (purpose === "answer") {
        metrics.lastCompletionTokens = modelReply.usage?.completionTokens;
      }
      return modelReply;
    },
    ...(runSearch
      ? {
          search: (query: string, signal?: AbortSignal) => {
            const queryKind = URL.canParse(query) ? "url" : "query";
            const queryHost = queryKind === "url" ? new URL(query).hostname : undefined;
            return trace.traced(
              "search.call",
              { query, kind: queryKind, host: queryHost ?? null },
              () => runSearch(query, signal),
              (searchResultText) => ({ chars: searchResultText.length }),
            );
          },
        }
      : {}),
    ...(fetchAsset
      ? {
          asset: (url: string, signal?: AbortSignal) =>
            trace.traced(
              "asset.fetch",
              { url },
              () => fetchAsset(url, signal),
              (assetResult) =>
                assetResult.ok
                  ? { kind: assetResult.asset.kind, bytes: assetResult.asset.size }
                  : { fallback: assetResult.fallback, reason: assetResult.reason },
            ),
        }
      : {}),
  };
}

// Ancestors carry metadata only; the current node carries image bytes, which
// live in this request and are never written back to markdown.
const promptContextFor = (run: Run, node: Node): PromptContext => ({
  ancestors: node.parentId ? lineageWithAssets(run.userId, node.parentId) : [],
  current: {
    origin: node.origin,
    markdown: node.markdown,
    assets: listStoredAssets(run.userId, node.id),
  },
  isRoot: node.parentId === null,
});

async function executeAnswerRun(run: Run, node: Node) {
  const { signal } = run.abort;
  const runTimeoutTimer = setTimeout(() => run.abort.abort("timeout"), RUN_TIMEOUT_MS);
  const metrics: RunMetrics = { modelCalls: 0 };
  let answerMeta: Meta = {
    title: node.title,
    sources: [],
    followups: [],
    attachments: node.attachments,
  };
  let answerMarkdown = "";
  let gapMarkdown = "";
  let runOutcome: { status: SettledCardStatus; error: string } = { status: "failed", error: "" };

  const emitPacedEvent = async (event: Event) => {
    await broadcastToSubscribers(run, event);
    await new Promise((resolve) => setTimeout(resolve, TOKEN_PACE_MS));
  };

  // A generated title belongs to the card only while the row still carries the
  // title the run started with; a rename typed mid-run wins.
  const resolveCardTitle = (liveCard: Node, generatedTitle: string) =>
    liveCard.title !== node.title ? liveCard.title : generatedTitle;

  // One exit for both outcomes. Base the write on the live row, not the
  // run-start node: a card may have been dragged or resized while it streamed,
  // and the run owns only its own fields.
  const settleCard = (cause?: unknown) => {
    const abortReason = signal.reason;
    const cardStatus = !cause ? "answered" : abortReason === "cancel" ? "stopped" : "failed";
    const cardError =
      !cause || abortReason === "cancel"
        ? ""
        : abortReason === "timeout"
          ? "Timed out"
          : failureReason(cause);
    runOutcome = { status: cardStatus, error: cardError };
    const storedGapMarkdown = gapMarkdown.trim();
    const liveCard = getNode(run.userId, node.id) ?? node;
    saveCardPatch(run.userId, liveCard, {
      ...answerMeta,
      title: resolveCardTitle(liveCard, answerMeta.title),
      markdown: answerMarkdown,
      ...(storedGapMarkdown ? { gap: storedGapMarkdown } : {}),
      ctxTokens: lineageTokenCount(metrics),
      status: cardStatus,
      error: cardError,
    });
  };

  // One terminal notification per run. A success never becomes a failure push
  // even if something throws after the card is saved.
  let noticeSent = false;
  const sendTerminalNotice = (kind: "completion" | "failure") => {
    if (noticeSent) return;
    noticeSent = true;
    void notify(kind, run.userId, node.burrowId, { nodeId: node.id }).catch(() => undefined);
  };

  try {
    // The first event carries the stored row, so the client never guesses at
    // placement, title or defaults.
    await broadcastToSubscribers(run, { nodeId: node.id, type: "node.pending", node });

    const agentProviders = createAgentProviders(run, node, metrics);
    const answerGraph = buildGraph(agentProviders);
    // One stable session per turn: retries and the gap step reuse its cache.
    const sessionId = node.id;
    const promptContext = promptContextFor(run, node);
    const graphChunks = await answerGraph.stream(
      {
        promptContext,
        sessionId,
        attachedAssetUrls: node.attachments,
      },
      { streamMode: "custom", signal: run.abort.signal, recursionLimit: GRAPH_RECURSION_LIMIT },
    );

    for await (const chunk of graphChunks as AsyncIterable<GraphChunk>) {
      // The graph can finish producing before we finish pacing tokens; abort here
      // too, so stop and timeout still cut the visible stream.
      signal.throwIfAborted();
      if (chunk.type === "meta") {
        // The header precedes the body tokens and carries no ctxTokens: the
        // run still has to finish, so lineage size belongs to node.done.
        const liveCard = getNode(run.userId, node.id);
        answerMeta = {
          title: liveCard ? resolveCardTitle(liveCard, chunk.title) : chunk.title,
          sources: chunk.sources,
          followups: chunk.followups,
          attachments: chunk.attachments,
        };
        // The root names its burrow; the client hears only about a name that stuck.
        const renamedBurrowTitle = !node.parentId
          ? renameBurrowToRoot(run.userId, node, answerMeta.title)
          : null;
        await broadcastToSubscribers(run, {
          nodeId: node.id,
          type: "node.meta",
          ...answerMeta,
          ...(renamedBurrowTitle ? { burrowTitle: renamedBurrowTitle } : {}),
        });
      } else if (chunk.type === "progress") {
        trace.event("run.progress", { line: chunk.line });
        await broadcastToSubscribers(run, {
          nodeId: node.id,
          type: "node.progress",
          line: chunk.line,
        });
      } else {
        answerMarkdown += chunk.text;
        await emitPacedEvent({ nodeId: node.id, type: "node.token", text: chunk.text });
      }
    }

    // An answer with no text is a failed run, not an empty card: retry is the
    // only way forward, and the stored meta (title, sources) is kept.
    if (!answerMarkdown.trim()) throw new Error("The card came back empty.");

    if (node.prediction) {
      const gapRequest = buildGapRequest({
        question: askTextOf(node.origin) || node.title,
        answer: answerMarkdown,
        prediction: node.prediction,
      });
      const gapReply = await agentProviders.model(gapRequest.messages, {
        sessionId,
        signal: run.abort.signal,
        purpose: "gap",
      });
      const gapReplyText = gapReply.content.trim();
      if (!gapReplyText) throw new Error("Empty gap explanation");
      for (const gapToken of streamTokensOf(gapReplyText)) {
        signal.throwIfAborted();
        gapMarkdown += gapToken;
        await emitPacedEvent({ nodeId: node.id, type: "node.gap.token", text: gapToken });
      }
    }

    settleCard();
    sendTerminalNotice("completion");
  } catch (cause) {
    settleCard(cause);
    if (runOutcome.status === "failed") sendTerminalNotice("failure");
  } finally {
    clearTimeout(runTimeoutTimer);
    if (activeAnswerRuns.get(node.id) === run) activeAnswerRuns.delete(node.id);
    // One mapping from the card's outcome to the trace's terminal status; a
    // timeout is the only failure that gets its own name.
    const traceStatus =
      runOutcome.status === "failed" && signal.reason === "timeout"
        ? "timeout"
        : TRACE_STATUS_BY_CARD[runOutcome.status];
    run.trace.set({
      calls: metrics.modelCalls,
      ctx: lineageTokenCount(metrics) ?? null,
      chars: answerMarkdown.length,
      sources: answerMeta.sources.length,
      followups: answerMeta.followups.length,
    });
    run.trace.finish(traceStatus, runOutcome.error || undefined);
  }
}

export function startRun(
  userId: string,
  email: string,
  node: Node,
  trigger: "ask" | "retry" = "ask",
): Run {
  const run: Run = {
    userId,
    email,
    nodeId: node.id,
    burrowId: node.burrowId,
    abort: new AbortController(),
    subscribers: new Set(),
    done: Promise.resolve(),
    trace: trace.current(),
  };
  activeAnswerRuns.set(node.id, run);
  run.done = trace.run(
    {
      name: "answer",
      trigger,
      email,
      burrowId: node.burrowId,
      nodeId: node.id,
      attrs: {
        parentId: node.parentId ?? "root",
        origin: originKind(node.origin),
        prediction: Boolean(node.prediction),
        attachments: node.attachments.length,
      },
    },
    async (runTrace) => {
      run.trace = runTrace;
      // Let the starter subscribe before the first event is emitted.
      await Promise.resolve();
      await executeAnswerRun(run, node);
    },
  );
  return run;
}

export const getRun = (userId: string, nodeId: string) => {
  const run = activeAnswerRuns.get(nodeId);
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
  for (const run of activeAnswerRuns.values()) {
    if (run.userId === userId && run.burrowId === burrowId) run.abort.abort("cancel");
  }
}
