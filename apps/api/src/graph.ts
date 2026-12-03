import { Annotation, END, START, StateGraph, type LangGraphRunnableConfig } from "@langchain/langgraph";
import { assetKindFromUrl, type Meta, type Source } from "@burrowai/types";
import type { AssetResult } from "./assets.ts";
import { type ChatMessage, type ChatReply, type Model, type ToolCall } from "./llm.ts";
import { buildRequest, type LlmRequest, type PromptContext } from "./prompt.ts";
import { SEARCH_TOOL, searchText, sourcesFromMarkdown } from "./search.ts";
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
const replace = <T>(defaultValue: () => T) => ({
  reducer: (_prev: T, value: T) => value,
  default: defaultValue,
});

const State = Annotation.Root({
  // The inputs a prompt request needs; buildRequest turns them into messages.
  context: Annotation<PromptContext | null>(replace<PromptContext | null>(() => null)),
  fallbackTitle: Annotation<string>(replace<string>(() => "")),
  sessionId: Annotation<string>,
  // Conversation nodes return only their new turns; the reducer appends.
  messages: Annotation<ChatMessage[]>({
    reducer: (previous, next) => [...previous, ...next],
    default: () => [],
  }),
  rounds: Annotation<number>(replace<number>(() => 0)),
  sources: Annotation<Source[]>(replace<Source[]>(() => [])),
  attachments: Annotation<string[]>(replace<string[]>(() => [])),
  answer: Annotation<string>(replace<string>(() => "")),
  meta: Annotation<Meta>(
    replace<Meta>(() => ({ title: "", sources: [], followups: [], attachments: [] })),
  ),
  body: Annotation<string>(replace<string>(() => "")),
  errors: Annotation<string[]>(replace<string[]>(() => [])),
  repairs: Annotation<number>(replace<number>(() => 0)),
});

type GraphState = typeof State.State;

const emit = (config: LangGraphRunnableConfig, chunk: GraphChunk) =>
  (config.writer as ((chunk: GraphChunk) => void) | undefined)?.(chunk);

const progress = (config: LangGraphRunnableConfig, line: string) =>
  emit(config, { type: "progress", line });

const complete = (
  providers: AgentProviders,
  request: LlmRequest,
  state: GraphState,
  config: LangGraphRunnableConfig,
) =>
  providers.model(request.messages, {
    sessionId: state.sessionId,
    signal: config.signal,
    ...(request.tools ? { tools: request.tools } : {}),
  });

const contextOf = (state: GraphState): PromptContext => {
  if (!state.context) throw new Error("Missing prompt context");
  return state.context;
};

// A tool request is the last assistant turn, not a second copy in state.
const pendingToolCalls = (state: GraphState) => state.messages.at(-1)?.tool_calls ?? [];

const queryOf = (call: ToolCall) => {
  try {
    const { query } = JSON.parse(call.function.arguments) as { query?: unknown };
    return typeof query === "string" ? query.trim() : "";
  } catch {
    return "";
  }
};

const generateAnswer = (providers: AgentProviders) => async (
  state: GraphState,
  config: LangGraphRunnableConfig,
) => {
  progress(config, "Writing the answer…");
  // The first call seeds the conversation; later calls carry the tool history.
  const firstTurn = state.messages.length === 0;
  // The tool is on the first call and each round until the budget is spent.
  const request = buildRequest({
    ...contextOf(state),
    tools: state.rounds < MAX_RESEARCH_ROUNDS ? [SEARCH_TOOL] : undefined,
  });
  const reply: ChatReply = await complete(
    providers,
    { messages: firstTurn ? request.messages : state.messages, tools: request.tools },
    state,
    config,
  );
  // Seed the transcript once, then append only this assistant turn. A final
  // answer still lives in `answer`; only tool calls need to stay in history.
  return {
    answer: reply.content,
    messages: [
      ...(firstTurn ? request.messages : []),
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

const research = (providers: AgentProviders) => async (
  state: GraphState,
  config: LangGraphRunnableConfig,
) => {
  const sources = new Map(state.sources.map((source) => [source.url, source]));
  const attachments = new Set(state.attachments);
  const results: ChatMessage[] = [];

  const searchOne = async (call: ToolCall) => {
    const query = queryOf(call);
    if (!query) {
      emit(config, { type: "log", event: "search.skipped", fields: { reason: "empty query" } });
      return "Search failed: the query was empty.";
    }

    const url = URL.canParse(query) ? new URL(query) : null;
    if (url && providers.asset && assetKindFromUrl(query)) {
      progress(config, "Downloading asset…");
      try {
        const result = await providers.asset(url.href, config.signal);
        if (result.ok) {
          const { asset } = result;
          attachments.add(asset.url);
          return `Downloaded ${asset.kind} “${asset.name}” (${asset.size} bytes): ${asset.url}`;
        }
        if (!result.fallback) {
          progress(config, "Asset download failed; continuing.");
          return `Asset download failed: ${result.reason}`;
        }
      } catch (error) {
        // A cancelled run must still propagate its abort.
        if (config.signal?.aborted) throw error;
        progress(config, "Asset download failed; continuing.");
        return "Asset download failed.";
      }
    }

    // A missing provider is the one silent path: log it, so the run's logs show
    // the tool was requested and why nothing was fetched.
    if (!providers.search) {
      emit(config, { type: "log", event: "search.skipped", fields: { reason: "no provider", query } });
      return "No search provider is configured.";
    }
    progress(config, "Searching the web…");
    try {
      const text = searchText(await providers.search(query, config.signal));
      if (!text.trim()) return "No search results.";
      // A page fetched by URL is its own source, even when the text links nothing.
      if (url) sources.set(url.href, { title: url.href, url: url.href });
      for (const source of sourcesFromMarkdown(text)) sources.set(source.url, source);
      return text;
    } catch (error) {
      if (config.signal?.aborted) throw error;
      progress(config, "Search failed; continuing.");
      return "Search failed.";
    }
  };

  // Tool calls from one turn run sequentially, one request each.
  for (const call of pendingToolCalls(state)) {
    results.push({ role: "tool", tool_call_id: call.id, content: await searchOne(call) });
  }

  return {
    messages: results,
    sources: [...sources.values()],
    attachments: [...attachments],
    rounds: state.rounds + 1,
  };
};

const validate = async (state: GraphState, config: LangGraphRunnableConfig) => {
  const next = await validateAnswer(
    state.answer,
    new Set(state.sources.map((source) => source.url)),
    contextOf(state).isRoot,
  );
  // Why a repair fired is the only way to tune the prompt later.
  if (next.errors.length) {
    emit(config, { type: "log", event: "validate.errors", fields: { errors: next.errors } });
  }
  // Repairs may return nothing. Keep the last header and any usable body, so a
  // failed node still shows what it knew and the original can still answer.
  return {
    ...next,
    meta: {
      title: next.meta.title || state.meta.title,
      sources: next.meta.sources.length ? next.meta.sources : state.meta.sources,
      followups: next.meta.followups.length ? next.meta.followups : state.meta.followups,
      attachments: state.attachments,
    },
    body: next.body.trim() ? next.body : state.body,
  };
};

const repairAnswer = (providers: AgentProviders) => async (
  state: GraphState,
  config: LangGraphRunnableConfig,
) => {
  progress(config, "Fixing the answer…");
  const request = buildRequest({
    kind: "repair",
    context: contextOf(state),
    answer: state.answer,
    errors: state.errors,
  });
  const reply = await complete(providers, request, state, config);
  return { answer: reply.content, repairs: state.repairs + 1 };
};

const streamAnswer = (state: GraphState, config: LangGraphRunnableConfig) => {
  emit(config, {
    type: "meta",
    title: state.meta.title.trim() || state.fallbackTitle,
    sources: state.sources.length ? state.sources : state.meta.sources,
    followups: state.meta.followups,
    attachments: state.attachments,
  });
  // A body is the only streamable output; headers alone are a failed run.
  if (!state.body.trim()) throw new Error("Empty answer");
  for (const text of state.body.match(/\S+\s*/g) ?? []) emit(config, { type: "token", text });
  return {};
};

export function buildGraph(providers: AgentProviders) {
  const afterGenerate = (state: GraphState) =>
    pendingToolCalls(state).length > 0 && state.rounds < MAX_RESEARCH_ROUNDS
      ? "search"
      : "validate";
  const afterValidate = (state: GraphState) =>
    state.errors.length === 0 || state.repairs >= MAX_REPAIRS ? "stream" : "repair";

  return new StateGraph(State)
    .addNode("generate", generateAnswer(providers))
    .addNode("search", research(providers))
    .addNode("validate", validate)
    .addNode("repair", repairAnswer(providers))
    .addNode("stream", streamAnswer)
    .addEdge(START, "generate")
    .addConditionalEdges("generate", afterGenerate, { search: "search", validate: "validate" })
    .addEdge("search", "generate")
    .addConditionalEdges("validate", afterValidate, { repair: "repair", stream: "stream" })
    .addEdge("repair", "validate")
    .addEdge("stream", END)
    .compile();
}
