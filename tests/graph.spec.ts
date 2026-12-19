import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import {
  buildGraph,
  GRAPH_RECURSION_LIMIT,
  type AgentProviders,
  type GraphChunk,
} from "../apps/api/src/graph.ts";
import {
  contentText,
  ProviderHttpError,
  type ChatMessage,
  type ChatReply,
  type Model,
  type ToolSpec,
} from "../apps/api/src/llm.ts";
import { sourcesFromMarkdown, unreadableUrlReason } from "../apps/api/src/search.ts";
import { trace } from "../apps/api/src/trace.ts";
import { resetTraceStore } from "../apps/api/src/trace-store.ts";
import { checkAnswerBody } from "../apps/api/src/answer-check.ts";
import { CRITIC_FAILURE_CLASSES } from "../apps/api/src/compose.ts";

const traceDir = mkdtempSync(join(tmpdir(), "burrowai-graph-"));
const tracePath = join(traceDir, "burrowai.db");

// Selected per file, not at import: a worker spawned for another spec must not
// inherit this temp database path.
test.beforeAll(() => {
  process.env.TRACE_DB_PATH = tracePath;
  process.env.TRACE_STDOUT = "0";
  resetTraceStore();
});

test.afterAll(() => {
  resetTraceStore();
  delete process.env.TRACE_DB_PATH;
  delete process.env.TRACE_STDOUT;
  rmSync(traceDir, { recursive: true, force: true });
});

const BODY = "Grow by one segment per RTT, halve on loss.";
const CHATTY_BODY = "Let's break this down. Grow by one segment per RTT, halve on loss.";
const FOLLOWUPS = ["How does loss cut the window?", "Why probe every RTT?"];
const EVIDENCE = "Pages: https://a.example/one and https://a.example/one and https://b.example/two.";
const EVIDENCE_URLS = new Set(["https://a.example/one", "https://b.example/two"]);

type RecordedTurn = {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  sessionId?: string;
  responseFormat?: Record<string, unknown>;
};

const replyWithText = (content: string): ChatReply => ({ content, toolCalls: [], reasoning: "" });

const searchToolReply = (query: string, id = "call_1"): ChatReply => ({
  content: "",
  toolCalls: [
    { id, type: "function", function: { name: "web_search", arguments: JSON.stringify({ query }) } },
  ],
  reasoning: "",
});

const emptyBlockingIssues = () =>
  Object.fromEntries(CRITIC_FAILURE_CLASSES.map((failureClass) => [failureClass, ""]));

const reviewText = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    title: "Additive increase",
    followups: FOLLOWUPS,
    blockingIssues: emptyBlockingIssues(),
    minorIssues: [],
    revisionSummary: "",
    ...overrides,
  });

const blockingReview = (failureClass: string, problem: string) =>
  reviewText({
    blockingIssues: { ...emptyBlockingIssues(), [failureClass]: problem },
    revisionSummary: "Do not repeat the blocking pattern; keep the rest of the draft.",
  });

function scriptModel(scriptOptions: {
  drafts?: (string | ChatReply)[];
  reviews?: (string | ChatReply)[];
  search?: AgentProviders["search"];
  pages?: AgentProviders["pages"];
  rejectReviewFormat?: boolean;
}) {
  const turns: RecordedTurn[] = [];
  const reviewTurns: RecordedTurn[] = [];
  const draftReplies = (scriptOptions.drafts ?? []).map((draft) =>
    typeof draft === "string" ? replyWithText(draft) : draft,
  );
  const reviewReplies = (scriptOptions.reviews ?? []).map((review) =>
    typeof review === "string" ? replyWithText(review) : review,
  );
  const model: Model = async (messages, callOptions = {}) => {
    const recorded = {
      messages,
      tools: callOptions.tools,
      sessionId: callOptions.sessionId,
      responseFormat: callOptions.responseFormat,
    };
    if (callOptions.responseFormat) {
      reviewTurns.push(recorded);
      if (scriptOptions.rejectReviewFormat) {
        throw new ProviderHttpError(400, "response_format is not supported");
      }
      return reviewReplies.shift() ?? replyWithText(reviewText());
    }
    turns.push(recorded);
    return draftReplies.shift() ?? replyWithText("");
  };
  return {
    turns,
    reviewTurns,
    providers: {
      model,
      search: scriptOptions.search,
      pages: scriptOptions.pages,
    } as AgentProviders,
  };
}

async function runGraph(
  providers: AgentProviders,
  question = "What is additive increase?",
  ancestorAnswer = "",
) {
  const graphChunks: GraphChunk[] = [];
  const promptContext = {
    ancestors: ancestorAnswer
      ? [{ origin: { question: "Parent question" }, markdown: ancestorAnswer }]
      : [],
    current: { origin: { question }, markdown: "" },
  };
  await trace.run({ name: "answer", trigger: "ask" }, async () => {
    const chunkStream = await buildGraph(providers).stream(
      { promptContext, sessionId: "session_1" },
      { streamMode: "custom", recursionLimit: GRAPH_RECURSION_LIMIT },
    );
    for await (const chunk of chunkStream) graphChunks.push(chunk as GraphChunk);
  });
  return graphChunks;
}

type StoredEvent = { name: string; at: number; attrs: Record<string, unknown> };

const storedEvents = (): StoredEvent[] => {
  const db = new DatabaseSync(tracePath);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const run = db
      .prepare("SELECT trace_id, events_json FROM traces ORDER BY started_at DESC, rowid DESC LIMIT 1")
      .get() as { trace_id: string; events_json: string };
    const spans = db
      .prepare("SELECT events_json FROM spans WHERE trace_id = ?")
      .all(run.trace_id) as { events_json: string }[];
    return [run.events_json, ...spans.map((span) => span.events_json)].flatMap(
      (events) => JSON.parse(events) as StoredEvent[],
    );
  } finally {
    db.close();
  }
};

const progressLines = (chunks: GraphChunk[]) =>
  chunks.flatMap((chunk) => (chunk.type === "progress" ? [chunk.line] : []));
const streamedText = (chunks: GraphChunk[]) =>
  chunks.flatMap((chunk) => (chunk.type === "token" ? [chunk.text] : [])).join("");
const metaChunkOf = (chunks: GraphChunk[]) => {
  const meta = chunks.find((chunk) => chunk.type === "meta");
  if (meta?.type !== "meta") throw new Error("no meta chunk");
  return meta;
};

test("a free-form generator can search, then the critic names the card", async () => {
  const seen: string[] = [];
  const { turns, reviewTurns, providers } = scriptModel({
    drafts: [searchToolReply("additive increase"), BODY],
    search: async (query) => {
      seen.push(query);
      return EVIDENCE;
    },
  });

  const chunks = await runGraph(providers, "What is additive increase?", "Parent answer");

  expect(seen).toEqual(["additive increase"]);
  expect(turns).toHaveLength(2);
  // The generator never asks for a schema: structured output disables tools.
  expect(turns.every((turn) => turn.responseFormat === undefined)).toBe(true);
  expect(turns.every((turn) => turn.sessionId === "session_1")).toBe(true);
  expect(turns[0].tools?.map((tool) => tool.function.name)).toEqual(["web_search"]);
  expect(turns[1].messages.map((message) => message.role)).toEqual([
    "system",
    "user",
    "assistant",
    "user",
    "assistant",
    "tool",
    "user",
  ]);
  expect(turns[1].messages.at(-2)).toEqual({
    role: "tool",
    tool_call_id: "call_1",
    content: EVIDENCE,
  });
  expect(contentText(turns[1].messages.at(-1)?.content ?? "")).toContain("<this-card>");

  expect(reviewTurns).toHaveLength(1);
  expect(reviewTurns[0].responseFormat).toMatchObject({
    type: "json_schema",
    json_schema: { name: "answer_review_child" },
  });
  const reviewPrompt = contentText(reviewTurns[0].messages.at(-1)?.content);
  expect(reviewPrompt).toContain("What is additive increase?");
  expect(reviewPrompt).toContain(BODY);

  expect(metaChunkOf(chunks)).toMatchObject({
    title: "Additive increase",
    followups: FOLLOWUPS,
    sources: [],
  });
  expect(streamedText(chunks)).toBe(BODY);
  expect(progressLines(chunks)).toEqual([
    "Writing the card…",
    "Searching the web…",
    "Writing the card…",
    "Reviewing the thread…",
  ]);
  const metaAt = chunks.findIndex((chunk) => chunk.type === "meta");
  const firstTokenAt = chunks.findIndex((chunk) => chunk.type === "token");
  expect(metaAt).toBeGreaterThan(-1);
  expect(firstTokenAt).toBeGreaterThan(metaAt);
});

test("search stops after six rounds, then the generator answers without the tool", async () => {
  let searches = 0;
  const { turns, providers } = scriptModel({
    drafts: [
      ...Array.from({ length: 6 }, (_, index) => searchToolReply(`query ${index}`, `call_${index}`)),
      BODY,
    ],
    search: async () => {
      searches += 1;
      return EVIDENCE;
    },
  });

  const chunks = await runGraph(providers);

  expect(searches).toBe(6);
  expect(turns).toHaveLength(7);
  expect(turns[6].tools).toBeUndefined();
  expect(progressLines(chunks).filter((line) => line === "Writing the card…")).toHaveLength(7);
});

test("a failed search is reported to the model and the answer continues", async () => {
  const { turns, providers } = scriptModel({
    drafts: [searchToolReply("additive increase"), BODY],
    search: async () => {
      throw new Error("search down");
    },
  });
  const chunks = await runGraph(providers);

  expect(progressLines(chunks)).toContain("Search failed; continuing.");
  expect(turns[1].messages.at(-2)).toEqual({
    role: "tool",
    tool_call_id: "call_1",
    content: "Search failed.",
  });
});

test("a URL read once is replayed from the run cache", async () => {
  const pageUrl = "https://example.com/page";
  let searches = 0;
  const { turns, providers } = scriptModel({
    drafts: [
      searchToolReply(pageUrl, "call_1"),
      searchToolReply(pageUrl, "call_2"),
      BODY,
    ],
    search: async () => {
      searches += 1;
      return EVIDENCE;
    },
  });

  const chunks = await runGraph(providers);

  expect(searches).toBe(1);
  expect(turns).toHaveLength(3);
  expect(turns[2].messages.at(-2)).toEqual({
    role: "tool",
    tool_call_id: "call_2",
    content: EVIDENCE,
  });
  expect(streamedText(chunks)).toBe(BODY);
  expect(storedEvents()).toContainEqual({
    name: "search.skipped",
    at: expect.any(Number),
    attrs: { reason: "cached page", url: pageUrl },
  });
});

test("a URL read from the burrow cache is not searched again", async () => {
  const pageUrl = "https://example.com/page";
  let searches = 0;
  let writes = 0;
  const { turns, providers } = scriptModel({
    drafts: [searchToolReply(pageUrl), BODY],
    search: async () => {
      searches += 1;
      return EVIDENCE;
    },
    pages: {
      read: (url) =>
        url === pageUrl ? { text: EVIDENCE, fetchedAt: 1_760_000_000_000 } : null,
      write: () => {
        writes += 1;
      },
    },
  });

  const chunks = await runGraph(providers);

  expect(searches).toBe(0);
  expect(writes).toBe(0);
  const toolResult = contentText(turns[1].messages.at(-2)?.content ?? "");
  expect(toolResult).toContain("Cached page read 2025-10-09T");
  expect(toolResult).toContain(EVIDENCE);
  expect(metaChunkOf(chunks).sources).toEqual([{ title: pageUrl, url: pageUrl }]);
  expect(storedEvents()).toContainEqual({
    name: "search.skipped",
    at: expect.any(Number),
    attrs: { reason: "burrow cache", url: pageUrl },
  });
});

test("a fetched URL is written back to the burrow cache", async () => {
  const pageUrl = "https://example.com/page";
  const evidence = `Page body. ${"More page text. ".repeat(20)}`;
  const writes: { url: string; text: string; fetchedAt: number }[] = [];
  const { providers } = scriptModel({
    drafts: [searchToolReply(pageUrl), BODY],
    search: async () => evidence,
    pages: {
      read: () => null,
      write: (url, text, fetchedAt) => writes.push({ url, text, fetchedAt }),
    },
  });

  await runGraph(providers);

  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ url: pageUrl, text: evidence });
  expect(writes[0].fetchedAt).toEqual(expect.any(Number));
});

test("the run can use every bounce and research round without hitting the graph limit", async () => {
  const { turns, providers } = scriptModel({
    drafts: [
      ...Array.from({ length: 6 }, (_, index) =>
        searchToolReply(`query ${index}`, `call_${index}`),
      ),
      ...Array.from({ length: 7 }, () => CHATTY_BODY),
    ],
    search: async () => EVIDENCE,
  });

  await expect(runGraph(providers)).rejects.toThrow("Prose opens with a windup");
  expect(turns).toHaveLength(13);
});

test("an index URL is skipped without calling search", async () => {
  const seen: string[] = [];
  const { turns, providers } = scriptModel({
    drafts: [searchToolReply("https://example.com/search?q=irrelevant"), BODY],
    search: async (query) => {
      seen.push(query);
      return EVIDENCE;
    },
  });

  await runGraph(providers);

  expect(seen).toEqual([]);
  expect(storedEvents()).toContainEqual({
    name: "search.skipped",
    at: expect.any(Number),
    attrs: {
      reason: "a site index page",
      url: "https://example.com/search?q=irrelevant",
    },
  });
  expect(contentText(turns[1].messages.at(-2)?.content ?? "")).toContain(
    "specific article or video URL",
  );
});

test("an OpenAI chat envelope is unwrapped and a fetched URL is its own source", async () => {
  const envelope = JSON.stringify({
    id: "chatcmpl-1",
    object: "chat.completion",
    choices: [{ index: 0, message: { role: "assistant", content: BODY }, finish_reason: "stop" }],
  });
  const page = "https://x.com/someone/status/123";
  const { turns, providers } = scriptModel({
    drafts: [searchToolReply(page), BODY],
    search: async () => envelope,
  });
  const chunks = await runGraph(providers, `What is this? ${page}`);

  expect(turns[1].messages.at(-2)).toEqual({
    role: "tool",
    tool_call_id: "call_1",
    content: BODY,
  });
  expect(metaChunkOf(chunks).sources).toEqual([{ title: page, url: page }]);
});

test("a static failure bounces with the draft and the exact issue", async () => {
  const { turns, providers } = scriptModel({ drafts: [CHATTY_BODY, BODY] });
  const chunks = await runGraph(providers);

  expect(turns).toHaveLength(2);
  const repairMessages = turns[1].messages;
  expect(repairMessages.at(-2)).toMatchObject({ role: "assistant", content: CHATTY_BODY });
  const revision = contentText(repairMessages.at(-1)?.content);
  expect(turns[1].responseFormat).toBeUndefined();
  expect(revision).not.toContain(CHATTY_BODY);
  expect(revision).toContain("[core] Prose opens with a windup");
  expect(revision).toContain("previous draft above");
  expect(streamedText(chunks)).toBe(BODY);
  expect(storedEvents()).toContainEqual({
    name: "bounce",
    at: expect.any(Number),
    attrs: expect.objectContaining({ branch: "repair", bounces: 1 }),
  });
});

test("an identity failure restarts without carrying the draft", async () => {
  const { turns, providers } = scriptModel({ drafts: ["э", BODY] });
  const chunks = await runGraph(providers);

  expect(turns).toHaveLength(2);
  const revision = contentText(turns[1].messages.at(-1)?.content);
  expect(revision).not.toContain("<draft>");
  expect(revision).toContain("Start over");
  expect(revision).toContain("[substance]");
  expect(streamedText(chunks)).toBe(BODY);
  expect(storedEvents()).toContainEqual({
    name: "bounce",
    at: expect.any(Number),
    attrs: expect.objectContaining({ branch: "restart" }),
  });
});

test("a repeated failure class keeps ancestors and adds a hard rule to the revision", async () => {
  const { turns, providers } = scriptModel({
    drafts: [CHATTY_BODY, CHATTY_BODY, CHATTY_BODY, BODY],
  });
  await runGraph(providers, "What is additive increase?", "Parent answer");

  expect(turns).toHaveLength(4);
  // Every bounce keeps the same system and ancestor prefix, so the provider's
  // prompt cache still hits. Only the final user turn changes.
  for (const turn of turns) {
    expect(
      turn.messages.some((message) => contentText(message.content).includes("Parent answer")),
    ).toBe(true);
    expect(contentText(turn.messages[0].content)).not.toContain("<hard-requirement>");
  }
  // Third bounce: the hard requirement lands on the revision tail.
  expect(contentText(turns[3].messages.at(-1)?.content)).toContain("<hard-requirement>");
  expect(storedEvents()).toContainEqual({
    name: "bounce",
    at: expect.any(Number),
    attrs: expect.objectContaining({ strict: true }),
  });
});

test("a critic blocker bounces; a minor never does", async () => {
  const { turns, reviewTurns, providers } = scriptModel({
    drafts: [BODY, BODY],
    reviews: [
      blockingReview("core", "The body never states the central idea."),
      reviewText({ minorIssues: ["One awkward sentence."] }),
    ],
  });
  const chunks = await runGraph(providers);

  expect(turns).toHaveLength(2);
  expect(reviewTurns).toHaveLength(2);
  const revision = contentText(turns[1].messages.at(-1)?.content);
  expect(revision).toContain("[core] The body never states the central idea.");
  expect(revision).toContain("Do not repeat the blocking pattern");
  expect(revision).not.toContain("<draft>");
  expect(streamedText(chunks)).toBe(BODY);
  expect(storedEvents()).toContainEqual({
    name: "review.issues",
    at: expect.any(Number),
    attrs: expect.objectContaining({ blocking: 1, classes: ["core"] }),
  });
});

test("an invalid critic record gets one correction before anything streams", async () => {
  const { reviewTurns, providers } = scriptModel({
    drafts: [BODY],
    reviews: ["not json", reviewText()],
  });
  const chunks = await runGraph(providers);

  expect(reviewTurns).toHaveLength(2);
  const correction = contentText(reviewTurns[1].messages.at(-1)?.content);
  expect(correction).toContain("That reply was invalid");
  expect(correction).toContain("Review must be a JSON object");
  expect(metaChunkOf(chunks).title).toBe("Additive increase");
});

test("a critic that ignores the schema through exhaustion fails clearly", async () => {
  const { providers } = scriptModel({ drafts: [BODY], reviews: ["not json", "still not json"] });
  await expect(runGraph(providers)).rejects.toThrow("Card review returned invalid JSON");
});

test("a provider that rejects json_schema fails instead of falling back", async () => {
  const { providers } = scriptModel({ drafts: [BODY], rejectReviewFormat: true });
  await expect(runGraph(providers)).rejects.toThrow("response_format is not supported");
});

test("bounce exhaustion fails after six bounces, never shipping junk", async () => {
  const { turns, providers } = scriptModel({
    drafts: Array.from({ length: 7 }, () => CHATTY_BODY),
  });

  await expect(runGraph(providers)).rejects.toThrow("Prose opens with a windup");
  expect(turns).toHaveLength(7);
});

test("an empty final draft fails with its named reason", async () => {
  const { providers } = scriptModel({ drafts: ["", ""] });
  await expect(runGraph(providers)).rejects.toThrow("The card came back empty.");
});

test("cancellation aborts the run mid-call", async () => {
  const controller = new AbortController();
  const model: Model = (_messages, options) =>
    new Promise<ChatReply>((_resolve, reject) => {
      setTimeout(() => controller.abort(), 10);
      options?.signal?.addEventListener("abort", () => reject(new Error("stopped")));
    });

  const events = await buildGraph({ model }).stream(
    {
      promptContext: { ancestors: [], current: { origin: { question: "Q" }, markdown: "" } },
      sessionId: "session_1",
    },
    {
      streamMode: "custom",
      signal: controller.signal,
      recursionLimit: GRAPH_RECURSION_LIMIT,
    },
  );
  const drain = async () => {
    for await (const _chunk of events) void _chunk;
  };
  await expect(drain()).rejects.toThrow();
});

test("body checks defer to the real math and mermaid runtimes", async () => {
  const problems = async (text: string) => (await checkAnswerBody(text)).map((issue) => issue.problem);
  expect(await problems(BODY)).toEqual([]);
  expect(await problems("```js\nx")).toContain("Unclosed code fence");
  expect((await problems("[bad](javascript:alert(1))")).join()).toContain("not HTTP(S)");
  expect((await problems("$\\frac{1}$")).join()).toContain("Math error");
  expect((await problems("```mermaid\nnot a diagram\n```")).join()).toContain("Mermaid error");
  expect(await problems("```md\n# heading\n```")).toContain("Response is wrapped in one code block");
  expect(
    (await checkAnswerBody("[ok](https://nope.example)", EVIDENCE_URLS))
      .map((issue) => issue.problem)
      .join(),
  ).toContain("not in the evidence");
  expect(
    await checkAnswerBody("[ok](https://nope.example)", EVIDENCE_URLS),
  ).toContainEqual(expect.objectContaining({ failureClass: "links" }));
});

test("language, substance and core are typed checks", async () => {
  const askText = "How does congestion control work?";
  expect(await checkAnswerBody("э", new Set(), askText)).toEqual([
    { failureClass: "substance", problem: "Response is too short to say anything useful (1 word)" },
    {
      failureClass: "language",
      problem: "Response must be written in the language of the question",
    },
  ]);
  expect(await checkAnswerBody("Halve the window.", new Set(), askText)).toEqual([
    { failureClass: "substance", problem: "Response is too short to say anything useful (3 words)" },
  ]);
  expect(
    (await checkAnswerBody("Grow by one segment per RTT.", new Set(), askText)).map(
      (issue) => issue.failureClass,
    ),
  ).toEqual([]);
  expect(
    (await checkAnswerBody(CHATTY_BODY, new Set(), askText)).map((issue) => issue.failureClass),
  ).toContain("core");
});

test("the 300-word ceiling is a typed check", async () => {
  const under = Array.from({ length: 300 }, () => "word").join(" ");
  const over = `${under} word`;
  expect((await checkAnswerBody(under, new Set(), "What is this?")).map((issue) => issue.failureClass)).not.toContain("length");
  expect((await checkAnswerBody(over, new Set(), "What is this?")).map((issue) => issue.failureClass)).toContain("length");
});

test("a Mermaid block does not spend the word ceiling", async () => {
  const under = Array.from({ length: 300 }, () => "word").join(" ");
  const diagram = "```mermaid\nflowchart LR\n  A[Noise] --> B[Cancel]\n```";
  const issues = await checkAnswerBody(`${under}\n\n${diagram}`, new Set(), "What is this?");
  expect(issues.map((issue) => issue.failureClass)).not.toContain("length");
});

test("sources are deduped https URLs titled by URL", () => {
  expect(sourcesFromMarkdown("https://a.example/x. https://a.example/x, https://b.example/y)")).toEqual([
    { title: "https://a.example/x", url: "https://a.example/x" },
    { title: "https://b.example/y", url: "https://b.example/y" },
  ]);
  expect(sourcesFromMarkdown("no links here")).toEqual([]);
  expect(
    sourcesFromMarkdown("See https://en.wikipedia.org/wiki/Thymbra_(plant) and [x](https://b.example/y)."),
  ).toEqual([
    {
      title: "https://en.wikipedia.org/wiki/Thymbra_(plant)",
      url: "https://en.wikipedia.org/wiki/Thymbra_(plant)",
    },
    { title: "https://b.example/y", url: "https://b.example/y" },
  ]);
});

test("the URL guard allows content pages and rejects generic index pages", () => {
  expect(unreadableUrlReason("https://example.com/article")).toBeNull();
  expect(unreadableUrlReason("https://example.com/")).toBeNull();
  expect(unreadableUrlReason("https://en.wikipedia.org/wiki/Thymbra_(plant)")).toBeNull();
  expect(unreadableUrlReason("https://www.youtube.com/watch?v=abc")).toBeNull();
  expect(unreadableUrlReason("https://youtu.be/abc123")).toBeNull();
  expect(unreadableUrlReason("https://x.com/someone/status/123")).toBeNull();
  expect(unreadableUrlReason("https://tiktok.com/@user/video/123")).toBeNull();

  expect(unreadableUrlReason("https://music.youtube.com/channel/UCBR8")).toBeNull();
  expect(unreadableUrlReason("https://www.youtube.com/results?search_query=x")).toContain("index");
  expect(unreadableUrlReason("https://example.com/search?q=x")).toContain("index");
  expect(unreadableUrlReason("https://example.com/feed")).toContain("index");
  expect(unreadableUrlReason("https://x.com/home")).toContain("index");
  expect(unreadableUrlReason("mailto:a@b.com")).toContain("http");
});
