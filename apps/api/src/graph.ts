import { Annotation, END, START, StateGraph, type LangGraphRunnableConfig } from "@langchain/langgraph";
import { assetKindFromUrl, type Meta, type Source } from "@burrowai/types";
import {
  bounceBranchOf,
  parseAnswerReview,
  type AnswerIssue,
  type AnswerReview,
  type FailureClass,
} from "./compose.ts";
import type { AssetResult } from "./assets.ts";
import {
  askStructured,
  type ChatMessage,
  type ChatPurpose,
  type ChatReply,
  type Model,
  type ToolCall,
} from "./llm.ts";
import {
  askTextOf,
  buildAnswerRequest,
  buildBounceRequest,
  buildReviewRequest,
  hardRequirementFor,
  withVoiceReminderMessage,
  type LlmRequest,
  type PromptContext,
} from "./prompt-builder.ts";
import { SEARCH_TOOL, searchText, unreadableUrlReason } from "./search.ts";
import { checkAnswerBody } from "./answer-check.ts";
import { proseWordCount, streamTokensOf } from "./text.ts";
import { trace } from "./trace.ts";

export type GraphChunk =
  | ({ type: "meta" } & Meta)
  | { type: "progress"; line: string }
  | { type: "token"; text: string };

export type AgentProviders = {
  model: Model;
  // One call searches or reads one page; the tool can be invoked again.
  search?: (query: string, signal?: AbortSignal) => Promise<string>;
  // The free curl path: verified images and PDFs, attached to the card.
  asset?: (url: string, signal?: AbortSignal) => Promise<AssetResult>;
  // A page read by URL can outlive this run. The graph checks it at the tool
  // call and writes each successful URL read back through.
  pages?: {
    read: (url: string) => { text: string; fetchedAt: number } | null;
    write: (url: string, text: string, fetchedAt: number) => void;
  };
};

// Six bounces after the first draft, all inside the run's wall clock.
const MAX_BOUNCES = 6;
const MAX_RESEARCH_ROUNDS = 6;
// LangGraph counts graph supersteps, not model calls. Worst case is 40:
// 6 searches, 7 drafts, 7 checks, 7 reviews, 6 bounces, 1 delivery.
export const GRAPH_RECURSION_LIMIT = 64;

// Every channel replaces its value; defaults make extra state optional.
const replaceChannel = <T>(defaultValue: () => T) => ({
  reducer: (_previousValue: T, nextValue: T) => nextValue,
  default: defaultValue,
});

const AnswerStateChannels = Annotation.Root({
  // The inputs a prompt request needs; the builders turn them into messages.
  promptContext: Annotation<PromptContext | null>(replaceChannel<PromptContext | null>(() => null)),
  sessionId: Annotation<string>,
  // The current tool loop. Empty means a new draft or revision starts next.
  currentConversation: Annotation<ChatMessage[]>(replaceChannel<ChatMessage[]>(() => [])),
  researchRounds: Annotation<number>(replaceChannel<number>(() => 0)),
  researchSources: Annotation<Source[]>(replaceChannel<Source[]>(() => [])),
  attachedAssetUrls: Annotation<string[]>(replaceChannel<string[]>(() => [])),
  draftBody: Annotation<string>(replaceChannel<string>(() => "")),
  blockingIssues: Annotation<AnswerIssue[]>(replaceChannel<AnswerIssue[]>(() => [])),
  answerReview: Annotation<AnswerReview | null>(replaceChannel<AnswerReview | null>(() => null)),
  bounces: Annotation<number>(replaceChannel<number>(() => 0)),
  failureCounts: Annotation<Partial<Record<FailureClass, number>>>(
    replaceChannel<Partial<Record<FailureClass, number>>>(() => ({})),
  ),
  // The critic's reason for the current bounce, and every page read by URL.
  revisionSummary: Annotation<string>(replaceChannel<string>(() => "")),
  pageCache: Annotation<Record<string, string>>(
    replaceChannel<Record<string, string>>(() => ({})),
  ),
});

type AnswerGraphState = typeof AnswerStateChannels.State;

const emitGraphChunk = (runnableConfig: LangGraphRunnableConfig, chunk: GraphChunk) =>
  (runnableConfig.writer as ((chunk: GraphChunk) => void) | undefined)?.(chunk);

const emitProgressLine = (runnableConfig: LangGraphRunnableConfig, line: string) =>
  emitGraphChunk(runnableConfig, { type: "progress", line });

const requestModelReply = (
  providers: AgentProviders,
  llmRequest: LlmRequest,
  state: AnswerGraphState,
  runnableConfig: LangGraphRunnableConfig,
  purpose: ChatPurpose,
) =>
  providers.model(llmRequest.messages, {
    sessionId: state.sessionId,
    signal: runnableConfig.signal,
    purpose,
    ...(llmRequest.tools ? { tools: llmRequest.tools } : {}),
    ...(llmRequest.responseFormat ? { responseFormat: llmRequest.responseFormat } : {}),
  });

const requirePromptContext = (state: AnswerGraphState): PromptContext => {
  if (!state.promptContext) throw new Error("Missing prompt context");
  return state.promptContext;
};

// The URLs a body may cite; empty means the answer did no research.
const allowedSourceUrlsOf = (state: AnswerGraphState) =>
  new Set(state.researchSources.map((source) => source.url));

// A tool request is the last assistant turn, not a second copy in state.
const lastTurnToolCalls = (state: AnswerGraphState) =>
  state.currentConversation.at(-1)?.tool_calls ?? [];

const assistantMessageFrom = (reply: ChatReply): ChatMessage => ({
  role: "assistant",
  content: reply.content,
  ...(reply.toolCalls.length ? { tool_calls: reply.toolCalls } : {}),
});

const searchQueryFrom = (toolCall: ToolCall) => {
  try {
    const { query } = JSON.parse(toolCall.function.arguments) as { query?: unknown };
    return typeof query === "string" ? query.trim() : "";
  } catch {
    return "";
  }
};

// A failure class that repeats becomes a hard rule on the revision tail. The
// cached system and ancestor prefix is never rewritten to escalate.
const failureClassesAtLeast = (
  failureCounts: Partial<Record<FailureClass, number>>,
  threshold: number,
): FailureClass[] =>
  (Object.entries(failureCounts) as [FailureClass, number][])
    .filter(([, failCount]) => failCount >= threshold)
    .map(([failureClass]) => failureClass);

const generateStep = (providers: AgentProviders) => async (
  state: AnswerGraphState,
  runnableConfig: LangGraphRunnableConfig,
) => {
  const continuingToolLoop = state.currentConversation.length > 0;
  const revising = !continuingToolLoop && state.blockingIssues.length > 0;
  const researchTools = state.researchRounds < MAX_RESEARCH_ROUNDS ? [SEARCH_TOOL] : undefined;
  const context = requirePromptContext(state);
  const hardRequirement = hardRequirementFor(failureClassesAtLeast(state.failureCounts, 3));

  let request: LlmRequest;
  if (revising) {
    const branch = bounceBranchOf(state.blockingIssues);
    emitProgressLine(
      runnableConfig,
      branch === "restart"
        ? `Rethinking the card… (round ${state.bounces + 1})`
        : `Revising the card… (round ${state.bounces + 1})`,
    );
    request = buildBounceRequest({
      context,
      draftBody: state.draftBody,
      issues: state.blockingIssues,
      branch,
      tools: researchTools,
      hardRequirement,
      revisionSummary: state.revisionSummary,
    });
  } else {
    emitProgressLine(runnableConfig, "Writing the card…");
    request = continuingToolLoop
      ? {
          messages: withVoiceReminderMessage(state.currentConversation),
          ...(researchTools ? { tools: researchTools } : {}),
        }
      : buildAnswerRequest({ context, tools: researchTools, hardRequirement });
  }

  const modelReply = await requestModelReply(providers, request, state, runnableConfig, "answer");

  // A tool call is research, not a draft: research runs, then this node returns.
  if (modelReply.toolCalls.length) {
    return {
      currentConversation: [...request.messages, assistantMessageFrom(modelReply)],
      ...(revising ? { blockingIssues: [] } : {}),
    };
  }

  return { draftBody: modelReply.content.trim(), currentConversation: [], blockingIssues: [] };
};

// Everything one research turn shares: the live provider set, the run config
// for progress/abort, and the caches that outlive a single tool call.
type ResearchToolkit = {
  providers: AgentProviders;
  runnableConfig: LangGraphRunnableConfig;
  knownSources: Map<string, Source>;
  downloadedAssetUrls: Set<string>;
  pageCache: Record<string, string>;
  searchFailures: number;
};

const reportAssetFailure = (toolkit: ResearchToolkit, reason: string) => {
  emitProgressLine(toolkit.runnableConfig, "Asset download failed; continuing.");
  return reason;
};

// The free download path. A provider verdict of "fall back" returns null so the
// same URL still goes to search; anything else is this call's result.
const downloadToolAsset = async (
  toolkit: ResearchToolkit,
  targetUrl: URL,
): Promise<string | null> => {
  const { providers, runnableConfig } = toolkit;
  if (!providers.asset) return null;
  emitProgressLine(runnableConfig, "Downloading asset…");
  try {
    const assetResult = await providers.asset(targetUrl.href, runnableConfig.signal);
    if (assetResult.ok) {
      const { asset } = assetResult;
      toolkit.downloadedAssetUrls.add(asset.url);
      return `Downloaded ${asset.kind} “${asset.name}” (${asset.size} bytes): ${asset.url}`;
    }
    if (!assetResult.fallback) {
      return reportAssetFailure(toolkit, `Asset download failed: ${assetResult.reason}`);
    }
  } catch (error) {
    // A cancelled run must still propagate its abort.
    if (runnableConfig.signal?.aborted) throw error;
    return reportAssetFailure(toolkit, "Asset download failed.");
  }
  return null;
};

const cachedPageText = (page: { text: string; fetchedAt: number }) =>
  `Cached page read ${new Date(page.fetchedAt).toISOString()}:\n\n${page.text}`;

const searchForToolCall = async (
  toolkit: ResearchToolkit,
  searchQuery: string,
  targetUrl: URL | null,
): Promise<string> => {
  const { providers, runnableConfig, pageCache } = toolkit;
  // A page is fetched at most once per run: a revision that asks for the same
  // URL gets the text it already read instead of paying for it again.
  if (targetUrl && pageCache[targetUrl.href] !== undefined) {
    trace.event("search.skipped", { reason: "cached page", url: targetUrl.href });
    return pageCache[targetUrl.href];
  }
  // A page read by another card in this burrow is checked at the tool call, not
  // loaded into every prompt. Cache hits still become sources if the answer
  // cites them.
  const storedPage = targetUrl ? providers.pages?.read(targetUrl.href) : null;
  if (targetUrl && storedPage) {
    trace.event("search.skipped", { reason: "burrow cache", url: targetUrl.href });
    const pageText = cachedPageText(storedPage);
    pageCache[targetUrl.href] = pageText;
    toolkit.knownSources.set(targetUrl.href, {
      title: targetUrl.href,
      url: targetUrl.href,
    });
    return pageText;
  }
  // A missing provider is the one silent path: log it, so the run's logs show
  // the tool was requested and why nothing was fetched.
  if (!providers.search) {
    trace.event("search.skipped", { reason: "no provider", query: searchQuery });
    return "No search provider is configured.";
  }
  emitProgressLine(runnableConfig, "Searching the web…");
  try {
    const searchResultText = searchText(
      await providers.search(searchQuery, runnableConfig.signal),
    );
    if (!searchResultText.trim()) return "No search results.";
    // Only a page fetched by URL is a known source; the scraped body is full
    // of page furniture (nav, socials, cross-links) that is not evidence.
    if (targetUrl) {
      pageCache[targetUrl.href] = searchResultText;
      toolkit.knownSources.set(targetUrl.href, {
        title: targetUrl.href,
        url: targetUrl.href,
      });
      providers.pages?.write(targetUrl.href, searchResultText, Date.now());
    }
    return searchResultText;
  } catch (error) {
    if (runnableConfig.signal?.aborted) throw error;
    toolkit.searchFailures += 1;
    emitProgressLine(runnableConfig, "Search failed; continuing.");
    return "Search failed.";
  }
};

const runResearchToolCall = async (
  toolkit: ResearchToolkit,
  toolCall: ToolCall,
): Promise<string> => {
  const searchQuery = searchQueryFrom(toolCall);
  if (!searchQuery) {
    trace.event("search.skipped", { reason: "empty query" });
    return "Search failed: the query was empty.";
  }

  const targetUrl = URL.canParse(searchQuery) ? new URL(searchQuery) : null;
  const assetKind = targetUrl ? assetKindFromUrl(searchQuery) : null;
  // A URL tool call should read a page, not a site index or media channel.
  if (targetUrl && !assetKind) {
    const urlProblem = unreadableUrlReason(targetUrl.href);
    if (urlProblem) {
      trace.event("search.skipped", { reason: urlProblem, url: targetUrl.href });
      return `Cannot read ${targetUrl.hostname}: that is ${urlProblem}. Pass a specific article or video URL, or search with keywords.`;
    }
  }
  if (targetUrl && assetKind) {
    const downloadedAsset = await downloadToolAsset(toolkit, targetUrl);
    if (downloadedAsset !== null) return downloadedAsset;
  }
  return searchForToolCall(toolkit, searchQuery, targetUrl);
};

const researchStep = (providers: AgentProviders) => async (
  state: AnswerGraphState,
  runnableConfig: LangGraphRunnableConfig,
) => {
  const toolkit: ResearchToolkit = {
    providers,
    runnableConfig,
    knownSources: new Map(state.researchSources.map((source) => [source.url, source])),
    downloadedAssetUrls: new Set(state.attachedAssetUrls),
    pageCache: { ...state.pageCache },
    searchFailures: 0,
  };

  // Tool calls from one turn run sequentially, one request each.
  const toolMessages: ChatMessage[] = [];
  for (const toolCall of lastTurnToolCalls(state)) {
    toolMessages.push({
      role: "tool",
      tool_call_id: toolCall.id,
      content: await runResearchToolCall(toolkit, toolCall),
    });
  }

  trace.event("research.round", {
    round: state.researchRounds + 1,
    calls: toolMessages.length,
    failures: toolkit.searchFailures,
    sources: toolkit.knownSources.size,
  });

  return {
    currentConversation: [...state.currentConversation, ...toolMessages],
    researchSources: [...toolkit.knownSources.values()],
    attachedAssetUrls: [...toolkit.downloadedAssetUrls],
    pageCache: toolkit.pageCache,
    researchRounds: state.researchRounds + 1,
  };
};

const bodyCheckStep = async (state: AnswerGraphState) => {
  const evidenceUrls = allowedSourceUrlsOf(state);
  const askText = askTextOf(requirePromptContext(state).current.origin);
  let checkedBody = state.draftBody;
  let bodyIssues = await checkAnswerBody(checkedBody, evidenceUrls, askText);
  // An unbalanced fence has exactly one safe mechanical fix; every other issue
  // needs the model to understand the body.
  if (bodyIssues.some((issue) => issue.problem === "Unclosed code fence")) {
    const closedFenceBody = `${checkedBody.replace(/\s*$/, "")}\n\`\`\``;
    const closedFenceIssues = await checkAnswerBody(closedFenceBody, evidenceUrls, askText);
    if (closedFenceIssues.length < bodyIssues.length) {
      checkedBody = closedFenceBody;
      bodyIssues = closedFenceIssues;
    }
  }
  // Why a bounce fired is the only way to tune the prompt later.
  trace.event("body.check", {
    errors: bodyIssues.map((issue) => issue.problem),
    words: proseWordCount(checkedBody),
  });
  return { draftBody: checkedBody, blockingIssues: bodyIssues };
};

// The critic writes the card's meta and says whether the body ships. A
// provider can ignore the schema, so an invalid record gets one correction.
const requestReview = async (
  providers: AgentProviders,
  state: AnswerGraphState,
  runnableConfig: LangGraphRunnableConfig,
): Promise<AnswerReview> => {
  const context = requirePromptContext(state);
  const askText = askTextOf(context.current.origin);
  const reviewRequest = buildReviewRequest({
    context,
    body: state.draftBody,
  });
  return askStructured({
    label: "Card review",
    messages: reviewRequest.messages,
    request: async (messages) =>
      (
        await requestModelReply(
          providers,
          { ...reviewRequest, messages },
          state,
          runnableConfig,
          "review",
        )
      ).content,
    check: (replyContent) =>
      parseAnswerReview(replyContent, Boolean(context.isRoot), askText),
    onInvalid: (errors) => trace.event("review.invalid", { errors }),
  });
};

const reviewStep = (providers: AgentProviders) => async (
  state: AnswerGraphState,
  runnableConfig: LangGraphRunnableConfig,
) => {
  emitProgressLine(runnableConfig, "Reviewing the thread…");
  const review = await requestReview(providers, state, runnableConfig);
  trace.event("review.issues", {
    round: state.bounces + 1,
    verdict: review.blockingIssues.length ? "bounce" : "accept",
    blocking: review.blockingIssues.length,
    minor: review.minorIssues.length,
    classes: [...new Set(review.blockingIssues.map((issue) => issue.failureClass))],
    problems: review.blockingIssues.map((issue) => issue.problem),
  });
  return { answerReview: review, blockingIssues: review.blockingIssues };
};

const bounceStep = (state: AnswerGraphState) => {
  const issues = state.blockingIssues;
  const failureCounts = { ...state.failureCounts };
  for (const failureClass of new Set(issues.map((issue) => issue.failureClass))) {
    failureCounts[failureClass] = (failureCounts[failureClass] ?? 0) + 1;
  }
  const bounces = state.bounces + 1;
  // A critic bounce carries the critic's note; a static bounce has none.
  const revisionSummary = state.answerReview?.revisionSummary ?? "";

  trace.event("bounce", {
    branch: bounceBranchOf(issues),
    bounces,
    classes: [...new Set(issues.map((issue) => issue.failureClass))],
    // The next generate derives the escalation rule from the counts; the event
    // records what that round will do.
    strict: failureClassesAtLeast(failureCounts, 3).length > 0,
  });
  return { bounces, failureCounts, answerReview: null, revisionSummary };
};

const failStep = (state: AnswerGraphState) => {
  if (!state.draftBody.trim()) throw new Error("The card came back empty.");
  const issue = state.blockingIssues[0];
  throw new Error(issue?.problem ?? "Unknown error");
};

const deliverStep = (state: AnswerGraphState, runnableConfig: LangGraphRunnableConfig) => {
  const review = state.answerReview;
  if (!review) throw new Error("The card review did not run.");
  const answerHeader: Meta = {
    title: review.title,
    // The server owns sources: they come from pages the run actually read.
    sources: state.researchSources,
    followups: review.followups,
    attachments: state.attachedAssetUrls,
  };
  trace.event("answer.header", {
    title: answerHeader.title,
    followups: answerHeader.followups.length,
    sources: answerHeader.sources.length,
  });
  // Header first: the body lands after the card already has its name and links.
  emitGraphChunk(runnableConfig, { type: "meta", ...answerHeader });
  for (const tokenText of streamTokensOf(state.draftBody)) {
    emitGraphChunk(runnableConfig, { type: "token", text: tokenText });
  }
  return {};
};

type GraphStep = (
  state: AnswerGraphState,
  runnableConfig: LangGraphRunnableConfig,
) => Promise<Partial<AnswerGraphState>> | Partial<AnswerGraphState>;

const tracedStep = (stepName: string, step: GraphStep): GraphStep => (state, runnableConfig) =>
  trace.traced(
    `graph.${stepName}`,
    { round: state.bounces + 1 },
    async () => step(state, runnableConfig),
  );

export function buildGraph(providers: AgentProviders) {
  const routeAfterGenerate = (state: AnswerGraphState) =>
    lastTurnToolCalls(state).length > 0 ? "search" : "check";
  const bounceOrFail = (state: AnswerGraphState) =>
    state.bounces < MAX_BOUNCES ? "bounce" : "fail";
  const routeAfterCheck = (state: AnswerGraphState) =>
    state.blockingIssues.length === 0 ? "review" : bounceOrFail(state);
  const routeAfterReview = (state: AnswerGraphState) =>
    state.blockingIssues.length === 0 ? "deliver" : bounceOrFail(state);

  return new StateGraph(AnswerStateChannels)
    .addNode("generate", tracedStep("generate", generateStep(providers)))
    .addNode("search", tracedStep("search", researchStep(providers)))
    .addNode("check", tracedStep("check", bodyCheckStep))
    .addNode("review", tracedStep("review", reviewStep(providers)))
    .addNode("bounce", tracedStep("bounce", bounceStep))
    .addNode("fail", tracedStep("fail", failStep))
    .addNode("deliver", tracedStep("deliver", deliverStep))
    .addEdge(START, "generate")
    .addConditionalEdges("generate", routeAfterGenerate, { search: "search", check: "check" })
    .addEdge("search", "generate")
    .addConditionalEdges("check", routeAfterCheck, {
      review: "review",
      bounce: "bounce",
      fail: "fail",
    })
    .addConditionalEdges("review", routeAfterReview, {
      deliver: "deliver",
      bounce: "bounce",
      fail: "fail",
    })
    .addEdge("bounce", "generate")
    .addEdge("fail", END)
    .addEdge("deliver", END)
    .compile();
}
