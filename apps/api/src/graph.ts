import { Annotation, END, START, StateGraph, type LangGraphRunnableConfig } from "@langchain/langgraph";
import { assetKindFromUrl, parseHeader, type Meta, type Source } from "@burrowai/types";
import type { AssetResult } from "./assets.ts";
import {
  type ChatMessage,
  type ChatPurpose,
  type ChatReply,
  type Model,
  type ToolCall,
} from "./llm.ts";
import { buildRequest, type LlmRequest, type PromptContext } from "./prompt.ts";
import { SEARCH_TOOL, searchText, unreadableUrlReason } from "./search.ts";
import { validateAnswer } from "./validate.ts";

export type GraphChunk =
  | ({ type: "meta" } & Meta)
  | { type: "progress"; line: string }
  | { type: "token"; text: string }
  // Debugging only: lands in the server log, never in the card.
  | { type: "log"; event: string; fields?: Record<string, unknown> };

export type AgentProviders = {
  model: Model;
  // One call searches or reads one page; the tool can be invoked again.
  search?: (query: string, signal?: AbortSignal) => Promise<string>;
  // The free curl path: verified images and PDFs, attached to the card.
  asset?: (url: string, signal?: AbortSignal) => Promise<AssetResult>;
};

const MAX_REPAIRS = 2;
const MAX_RESEARCH_ROUNDS = 6;

// Every channel replaces its value; defaults make extra state optional.
const replaceChannel = <T>(defaultValue: () => T) => ({
  reducer: (_prev: T, value: T) => value,
  default: defaultValue,
});

const State = Annotation.Root({
  // The inputs a prompt request needs; buildRequest turns them into messages.
  context: Annotation<PromptContext | null>(replaceChannel<PromptContext | null>(() => null)),
  fallbackTitle: Annotation<string>(replaceChannel<string>(() => "")),
  sessionId: Annotation<string>,
  // Conversation nodes return only their new turns; the reducer appends.
  messages: Annotation<ChatMessage[]>({
    reducer: (previous, next) => [...previous, ...next],
    default: () => [],
  }),
  rounds: Annotation<number>(replaceChannel<number>(() => 0)),
  sources: Annotation<Source[]>(replaceChannel<Source[]>(() => [])),
  attachments: Annotation<string[]>(replaceChannel<string[]>(() => [])),
  answer: Annotation<string>(replaceChannel<string>(() => "")),
  meta: Annotation<Meta>(
    replaceChannel<Meta>(() => ({ title: "", sources: [], followups: [], attachments: [] })),
  ),
  body: Annotation<string>(replaceChannel<string>(() => "")),
  errors: Annotation<string[]>(replaceChannel<string[]>(() => [])),
  repairs: Annotation<number>(replaceChannel<number>(() => 0)),
});

type GraphState = typeof State.State;

const emitChunk = (runnableConfig: LangGraphRunnableConfig, chunk: GraphChunk) =>
  (runnableConfig.writer as ((chunk: GraphChunk) => void) | undefined)?.(chunk);

const emitProgress = (runnableConfig: LangGraphRunnableConfig, line: string) =>
  emitChunk(runnableConfig, { type: "progress", line });

const requestCompletion = (
  providers: AgentProviders,
  llmRequest: LlmRequest,
  state: GraphState,
  runnableConfig: LangGraphRunnableConfig,
  purpose: ChatPurpose,
) =>
  providers.model(llmRequest.messages, {
    sessionId: state.sessionId,
    signal: runnableConfig.signal,
    purpose,
    ...(llmRequest.tools ? { tools: llmRequest.tools } : {}),
  });

const requirePromptContext = (state: GraphState): PromptContext => {
  if (!state.context) throw new Error("Missing prompt context");
  return state.context;
};

const URL_PATTERN = /https?:\/\/[^\s<>"'`)]+/g;

const urlsOf = (text: string) =>
  new Set((text.match(URL_PATTERN) ?? []).map((url) => url.replace(/[.,;:!?]+$/, "")));

const sameUrls = (first: string, second: string) => {
  const left = urlsOf(first);
  const right = urlsOf(second);
  return left.size === right.size && [...left].every((url) => right.has(url));
};

const wordCount = (text: string) => (text.match(/\S+/g) ?? []).length;

// The header is delivery-neutral; only the body is rewritten.
const splitAnswer = (answer: string) => {
  const { body } = parseHeader(answer);
  return { body, prefix: answer.slice(0, answer.length - body.length) };
};

// A tool request is the last assistant turn, not a second copy in state.
const lastTurnToolCalls = (state: GraphState) => state.messages.at(-1)?.tool_calls ?? [];

const searchQueryOf = (toolCall: ToolCall) => {
  try {
    const { query } = JSON.parse(toolCall.function.arguments) as { query?: unknown };
    return typeof query === "string" ? query.trim() : "";
  } catch {
    return "";
  }
};

const answerStep = (providers: AgentProviders) => async (
  state: GraphState,
  runnableConfig: LangGraphRunnableConfig,
) => {
  emitProgress(runnableConfig, "Writing the answer…");
  // The first call seeds the conversation; later calls carry the tool history.
  const isFirstTurn = state.messages.length === 0;
  // The tool is on the first call and each round until the budget is spent.
  const canSearch = state.rounds < MAX_RESEARCH_ROUNDS;
  const llmRequest = buildRequest({
    ...requirePromptContext(state),
    tools: canSearch ? [SEARCH_TOOL] : undefined,
  });
  const reply: ChatReply = await requestCompletion(
    providers,
    { messages: isFirstTurn ? llmRequest.messages : state.messages, tools: llmRequest.tools },
    state,
    runnableConfig,
    "answer",
  );
  // Seed the transcript once, then append only this assistant turn. A final
  // answer still lives in `answer`; only tool calls need to stay in history.
  return {
    answer: reply.content,
    messages: [
      ...(isFirstTurn ? llmRequest.messages : []),
      ...(reply.toolCalls.length
        ? [
            {
              role: "assistant" as const,
              content: reply.content,
              tool_calls: reply.toolCalls,
            },
          ]
        : []),
    ],
  };
};

const researchStep = (providers: AgentProviders) => async (
  state: GraphState,
  runnableConfig: LangGraphRunnableConfig,
) => {
  const sources = new Map(state.sources.map((source) => [source.url, source]));
  const attachments = new Set(state.attachments);
  const toolResults: ChatMessage[] = [];
  let failures = 0;

  const runToolCall = async (call: ToolCall) => {
    const query = searchQueryOf(call);
    if (!query) {
      emitChunk(runnableConfig, { type: "log", event: "search.skipped", fields: { reason: "empty query" } });
      return "Search failed: the query was empty.";
    }

    const url = URL.canParse(query) ? new URL(query) : null;
    const asset = url ? assetKindFromUrl(query) : null;
    // A URL tool call should read a page, not a site index or media channel.
    if (url && !asset) {
      const problem = unreadableUrlReason(url.href);
      if (problem) {
        emitChunk(runnableConfig, {
          type: "log",
          event: "search.skipped",
          fields: { reason: problem, url: url.href },
        });
        return `Cannot read ${url.hostname}: that is ${problem}. Pass a specific article or video URL, or search with keywords.`;
      }
    }
    if (url && providers.asset && asset) {
      emitProgress(runnableConfig, "Downloading asset…");
      try {
        const assetResult = await providers.asset(url.href, runnableConfig.signal);
        if (assetResult.ok) {
          const { asset } = assetResult;
          attachments.add(asset.url);
          return `Downloaded ${asset.kind} “${asset.name}” (${asset.size} bytes): ${asset.url}`;
        }
        if (!assetResult.fallback) {
          emitProgress(runnableConfig, "Asset download failed; continuing.");
          return `Asset download failed: ${assetResult.reason}`;
        }
      } catch (error) {
        // A cancelled run must still propagate its abort.
        if (runnableConfig.signal?.aborted) throw error;
        emitProgress(runnableConfig, "Asset download failed; continuing.");
        return "Asset download failed.";
      }
    }

    // A missing provider is the one silent path: log it, so the run's logs show
    // the tool was requested and why nothing was fetched.
    if (!providers.search) {
      emitChunk(runnableConfig, { type: "log", event: "search.skipped", fields: { reason: "no provider", query } });
      return "No search provider is configured.";
    }
    emitProgress(runnableConfig, "Searching the web…");
    try {
      const searchResultText = searchText(await providers.search(query, runnableConfig.signal));
      if (!searchResultText.trim()) return "No search results.";
      // Only a page fetched by URL is a known source; the scraped body is full
      // of page furniture (nav, socials, cross-links) that is not evidence.
      if (url) sources.set(url.href, { title: url.href, url: url.href });
      return searchResultText;
    } catch (error) {
      if (runnableConfig.signal?.aborted) throw error;
      failures += 1;
      emitProgress(runnableConfig, "Search failed; continuing.");
      return "Search failed.";
    }
  };

  // Tool calls from one turn run sequentially, one request each.
  for (const toolCall of lastTurnToolCalls(state)) {
    toolResults.push({
      role: "tool",
      tool_call_id: toolCall.id,
      content: await runToolCall(toolCall),
    });
  }

  emitChunk(runnableConfig, {
    type: "log",
    event: "research.round",
    fields: {
      round: state.rounds + 1,
      calls: toolResults.length,
      failures,
      sources: sources.size,
    },
  });

  return {
    messages: toolResults,
    sources: [...sources.values()],
    attachments: [...attachments],
    rounds: state.rounds + 1,
  };
};

const validateStep = async (state: GraphState, runnableConfig: LangGraphRunnableConfig) => {
  const validationResult = await validateAnswer(
    state.answer,
    new Set(state.sources.map((source) => source.url)),
    requirePromptContext(state).isRoot,
  );
  // Why a repair fired is the only way to tune the prompt later.
  if (validationResult.errors.length) {
    emitChunk(runnableConfig, { type: "log", event: "validate.errors", fields: { errors: validationResult.errors } });
  }
  // Repairs may return nothing. Keep the last header and any usable body, so a
  // failed node still shows what it knew and the original can still answer.
  return {
    ...validationResult,
    meta: {
      title: validationResult.meta.title || state.meta.title,
      sources: validationResult.meta.sources.length ? validationResult.meta.sources : state.meta.sources,
      followups: validationResult.meta.followups.length ? validationResult.meta.followups : state.meta.followups,
      attachments: state.attachments,
    },
    body: validationResult.body.trim() ? validationResult.body : state.body,
  };
};

const alignStep = (providers: AgentProviders) => async (
  state: GraphState,
  runnableConfig: LangGraphRunnableConfig,
) => {
  const { body, prefix } = splitAnswer(state.answer);
  // A failed or empty draft has nothing worth a delivery pass; stream decides.
  if (!body.trim()) return {};

  let reply: ChatReply;
  try {
    const llmRequest = buildRequest({
      kind: "align",
      context: requirePromptContext(state),
      body,
    });
    reply = await requestCompletion(providers, llmRequest, state, runnableConfig, "align");
  } catch (error) {
    if (runnableConfig.signal?.aborted) throw error;
    emitChunk(runnableConfig, {
      type: "log",
      event: "align.failed",
      fields: { error: error instanceof Error ? error.message : String(error) },
    });
    return {};
  }

  const aligned = reply.content.trim();
  if (!aligned) {
    emitChunk(runnableConfig, { type: "log", event: "align.failed", fields: { error: "empty reply" } });
    return {};
  }

  const candidate = `${prefix}${aligned}`;
  const validationResult = await validateAnswer(
    candidate,
    new Set(state.sources.map((source) => source.url)),
    requirePromptContext(state).isRoot,
  );
  const errors = [...validationResult.errors];
  // Delivery must not drop or invent a link.
  if (!sameUrls(body, aligned)) errors.push("Alignment changed the URLs");
  if (errors.length) {
    emitChunk(runnableConfig, { type: "log", event: "align.rejected", fields: { errors } });
    return {};
  }

  emitChunk(runnableConfig, {
    type: "log",
    event: "align.ok",
    fields: { before: wordCount(body), after: wordCount(aligned) },
  });
  return { answer: candidate, body: aligned };
};

const repairStep = (providers: AgentProviders) => async (
  state: GraphState,
  runnableConfig: LangGraphRunnableConfig,
) => {
  emitProgress(runnableConfig, "Fixing the answer…");
  const llmRequest = buildRequest({
    kind: "repair",
    context: requirePromptContext(state),
    answer: state.answer,
    errors: state.errors,
  });
  const reply = await requestCompletion(providers, llmRequest, state, runnableConfig, "repair");
  return { answer: reply.content, repairs: state.repairs + 1 };
};

const streamStep = (state: GraphState, runnableConfig: LangGraphRunnableConfig) => {
  emitChunk(runnableConfig, {
    type: "log",
    event: "run.research",
    fields: {
      rounds: state.rounds,
      sources: state.sources.length,
    },
  });
  emitChunk(runnableConfig, {
    type: "meta",
    title: state.meta.title.trim() || state.fallbackTitle,
    sources: state.sources.length ? state.sources : state.meta.sources,
    followups: state.meta.followups,
    attachments: state.attachments,
  });
  // A body is the only streamable output; headers alone are a failed run.
  if (!state.body.trim()) throw new Error("Empty answer");
  for (const text of state.body.match(/\S+\s*/g) ?? []) emitChunk(runnableConfig, { type: "token", text });
  return {};
};

export function buildGraph(providers: AgentProviders) {
  const afterGenerate = (state: GraphState) =>
    lastTurnToolCalls(state).length > 0 && state.rounds < MAX_RESEARCH_ROUNDS
      ? "search"
      : "validate";
  const afterValidate = (state: GraphState) =>
    state.errors.length === 0 || state.repairs >= MAX_REPAIRS ? "align" : "repair";

  return new StateGraph(State)
    .addNode("generate", answerStep(providers))
    .addNode("search", researchStep(providers))
    .addNode("validate", validateStep)
    .addNode("repair", repairStep(providers))
    .addNode("align", alignStep(providers))
    .addNode("stream", streamStep)
    .addEdge(START, "generate")
    .addConditionalEdges("generate", afterGenerate, { search: "search", validate: "validate" })
    .addEdge("search", "generate")
    .addConditionalEdges("validate", afterValidate, { repair: "repair", align: "align" })
    .addEdge("repair", "validate")
    .addEdge("align", "stream")
    .addEdge("stream", END)
    .compile();
}
