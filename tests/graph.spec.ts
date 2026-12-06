import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { buildGraph, type AgentProviders, type GraphChunk } from "../apps/api/src/graph.ts";
import { contentText, type ChatMessage, type ChatReply, type Model, type ToolSpec } from "../apps/api/src/llm.ts";
import { sourcesFromMarkdown, unreadableUrlReason } from "../apps/api/src/search.ts";
import { trace } from "../apps/api/src/trace.ts";
import { resetTraceStore } from "../apps/api/src/trace-store.ts";
import { validateAnswer } from "../apps/api/src/validate.ts";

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

const ANSWER = [
  "TITLE: Additive increase",
  "FOLLOWUPS: How does loss cut the window? | Why probe every RTT?",
  "",
  "Grow by one segment per RTT, halve on loss.",
].join("\n");
const BODY = "Grow by one segment per RTT, halve on loss.";
const EVIDENCE = "Pages: https://a.example/one and https://a.example/one and https://b.example/two.";
const EVIDENCE_URLS = new Set(["https://a.example/one", "https://b.example/two"]);

type Turn = { messages: ChatMessage[]; tools?: ToolSpec[]; sessionId?: string };

const reply = (content: string): ChatReply => ({ content, toolCalls: [] });

const searchCall = (query: string, id = "call_1"): ChatReply => ({
  content: "",
  toolCalls: [
    { id, type: "function", function: { name: "web_search", arguments: JSON.stringify({ query }) } },
  ],
});

const between = (text: string, start: string, end: string) => {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  return from === -1 || to === -1 ? "" : text.slice(from + start.length, to);
};

function script(options: {
  replies?: ChatReply[];
  fixes?: string[];
  search?: AgentProviders["search"];
  align?: (body: string) => ChatReply;
}) {
  const turns: Turn[] = [];
  const replies = [...(options.replies ?? [])];
  const fixes = [...(options.fixes ?? [])];
  const model: Model = async (messages, setup = {}) => {
    const last = contentText(messages.at(-1)?.content ?? "");
    // Alignment is a delivery pass: it never counts as a reasoning turn.
    if (last.includes("## Alignment")) {
      const body = between(last, "<answer>\n", "\n</answer>");
      return options.align ? options.align(body) : reply(body);
    }
    turns.push({ messages, tools: setup.tools, sessionId: setup.sessionId });
    if (last.includes("Fix the previous response")) {
      return reply(fixes.shift() ?? "");
    }
    return replies.shift() ?? reply("");
  };
  return { turns, providers: { model, search: options.search } as AgentProviders };
}

async function run(providers: AgentProviders, input = "What is additive increase?", lineage = "") {
  const chunks: GraphChunk[] = [];
  const context = {
    ancestors: lineage ? [{ origin: { question: "Parent question" }, markdown: lineage }] : [],
    current: { origin: { question: input }, markdown: "" },
  };
  await trace.run({ name: "answer", trigger: "ask" }, async () => {
    const events = await buildGraph(providers).stream(
      { context, fallbackTitle: input, sessionId: "session_1" },
      { streamMode: "custom" },
    );
    for await (const chunk of events) chunks.push(chunk as GraphChunk);
  });
  return chunks;
}

type StoredEvent = { name: string; at: number; attrs: Record<string, unknown> };

const lastEvents = (): StoredEvent[] => {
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

const progress = (chunks: GraphChunk[]) =>
  chunks.flatMap((chunk) => (chunk.type === "progress" ? [chunk.line] : []));
const tokens = (chunks: GraphChunk[]) =>
  chunks.flatMap((chunk) => (chunk.type === "token" ? [chunk.text] : [])).join("");
const metaOf = (chunks: GraphChunk[]) => {
  const meta = chunks.find((chunk) => chunk.type === "meta");
  if (meta?.type !== "meta") throw new Error("no meta chunk");
  return meta;
};

test("a web_search query answers from the raw results without scraping their links", async () => {
  const seen: string[] = [];
  const { turns, providers } = script({
    replies: [searchCall("additive increase"), reply(ANSWER)],
    search: async (query) => {
      seen.push(query);
      return EVIDENCE;
    },
  });

  const chunks = await run(providers, "What is additive increase?", "Parent answer");

  expect(seen).toEqual(["additive increase"]);
  expect(turns).toHaveLength(2);
  expect(turns.every((turn) => turn.sessionId === "session_1")).toBe(true);
  expect(turns[0].tools?.map((tool) => tool.function.name)).toEqual(["web_search"]);
  expect(turns[1].messages.map((message) => message.role)).toEqual([
    "system",
    "user",
    "assistant",
    "user",
    "assistant",
    "tool",
  ]);
  expect(turns[1].messages[4].tool_calls?.[0]).toMatchObject({ id: "call_1", type: "function" });
  expect(turns[1].messages[5]).toEqual({
    role: "tool",
    tool_call_id: "call_1",
    content: EVIDENCE,
  });

  expect(metaOf(chunks)).toMatchObject({
    title: "Additive increase",
    followups: ["How does loss cut the window?", "Why probe every RTT?"],
    // A query is not a source; links inside the scraped body are page furniture.
    sources: [],
  });
  expect(tokens(chunks)).toBe(BODY);
  expect(progress(chunks)).toEqual([
    "Writing the answer…",
    "Searching the web…",
    "Writing the answer…",
  ]);
});

test("search stops after six rounds, then the model answers without the tool", async () => {
  let searches = 0;
  const { turns, providers } = script({
    replies: [
      ...Array.from({ length: 6 }, (_, index) => searchCall(`query ${index}`, `call_${index}`)),
      reply(ANSWER),
    ],
    search: async () => {
      searches += 1;
      return EVIDENCE;
    },
  });

  const chunks = await run(providers);

  expect(searches).toBe(6);
  expect(turns).toHaveLength(7);
  expect(turns[6].tools).toBeUndefined();
  expect(progress(chunks)).toEqual([
    "Writing the answer…",
    ...Array.from({ length: 6 }, () => ["Searching the web…", "Writing the answer…"]).flat(),
  ]);
  // Query searches scrape no links, so maxing the rounds adds no sources.
  expect(metaOf(chunks).sources).toHaveLength(0);
});

test("the research tool is offered even without a search provider", async () => {
  const { turns, providers } = script({ replies: [reply(ANSWER)] });
  const chunks = await run(providers);

  expect(turns).toHaveLength(1);
  expect(turns[0].tools?.map((tool) => tool.function.name)).toEqual(["web_search"]);
  expect(progress(chunks)).toEqual(["Writing the answer…"]);
  expect(metaOf(chunks).sources).toEqual([]);
  expect(tokens(chunks)).toBe(BODY);
});

test("a failed search is reported to the model and the answer continues", async () => {
  const { turns, providers } = script({
    replies: [searchCall("additive increase"), reply(ANSWER)],
    search: async () => {
      throw new Error("search down");
    },
  });
  const chunks = await run(providers);

  expect(progress(chunks)).toContain("Search failed; continuing.");
  expect(metaOf(chunks).sources).toEqual([]);
  expect(turns).toHaveLength(2);
  expect(turns[1].messages.at(-1)).toEqual({
    role: "tool",
    tool_call_id: "call_1",
    content: "Search failed.",
  });
});

test("an index URL is skipped without calling search", async () => {
  const seen: string[] = [];
  const { turns, providers } = script({
    replies: [searchCall("https://example.com/search?q=irrelevant"), reply(ANSWER)],
    search: async (query) => {
      seen.push(query);
      return EVIDENCE;
    },
  });

  const chunks = await run(providers);

  expect(seen).toEqual([]);
  expect(lastEvents()).toContainEqual({
    name: "search.skipped",
    at: expect.any(Number),
    attrs: {
      reason: "a site index page",
      url: "https://example.com/search?q=irrelevant",
    },
  });
  expect(contentText(turns[1].messages.at(-1)?.content ?? "")).toContain(
    "specific article or video URL",
  );
  expect(tokens(chunks)).toBe(BODY);
});

test("the URL guard allows content pages and rejects generic index pages", () => {
  expect(unreadableUrlReason("https://example.com/article")).toBeNull();
  expect(unreadableUrlReason("https://example.com/")).toBeNull();
  expect(unreadableUrlReason("https://en.wikipedia.org/wiki/Thymbra_(plant)")).toBeNull();
  expect(unreadableUrlReason("https://www.youtube.com/watch?v=abc")).toBeNull();
  expect(unreadableUrlReason("https://youtu.be/abc123")).toBeNull();
  expect(unreadableUrlReason("https://x.com/someone/status/123")).toBeNull();
  expect(unreadableUrlReason("https://tiktok.com/@user/video/123")).toBeNull();

  // The guard is host-agnostic: a channel URL is only junk when its content is
  // irrelevant, which the provider has to judge.
  expect(unreadableUrlReason("https://music.youtube.com/channel/UCBR8")).toBeNull();
  expect(unreadableUrlReason("https://www.youtube.com/results?search_query=x")).toContain(
    "index",
  );
  expect(unreadableUrlReason("https://example.com/search?q=x")).toContain("index");
  expect(unreadableUrlReason("https://example.com/feed")).toContain("index");
  expect(unreadableUrlReason("https://x.com/home")).toContain("index");
  expect(unreadableUrlReason("mailto:a@b.com")).toContain("http");
});

test("an empty search response answers as if there were no evidence", async () => {
  const { turns, providers } = script({
    replies: [searchCall("additive increase"), reply(ANSWER)],
    search: async () => "  ",
  });
  const chunks = await run(providers);

  expect(metaOf(chunks).sources).toEqual([]);
  expect(tokens(chunks)).toBe(BODY);
  expect(turns[1].messages.at(-1)).toEqual({
    role: "tool",
    tool_call_id: "call_1",
    content: "No search results.",
  });
});

test("a tool call with no search provider is logged, not silently dropped", async () => {
  const { turns, providers } = script({
    replies: [searchCall("additive increase"), reply(ANSWER)],
  });
  await run(providers);

  expect(lastEvents()).toContainEqual({
    name: "search.skipped",
    at: expect.any(Number),
    attrs: { reason: "no provider", query: "additive increase" },
  });
  expect(turns[1].messages.at(-1)).toEqual({
    role: "tool",
    tool_call_id: "call_1",
    content: "No search provider is configured.",
  });
});

test("an OpenAI chat envelope is unwrapped and a fetched URL is its own source", async () => {
  const envelope = JSON.stringify({
    id: "chatcmpl-1",
    object: "chat.completion",
    choices: [{ index: 0, message: { role: "assistant", content: BODY }, finish_reason: "stop" }],
  });
  const page = "https://x.com/someone/status/123";
  const { turns, providers } = script({
    replies: [searchCall(page), reply(ANSWER)],
    search: async () => envelope,
  });
  const chunks = await run(providers, `What is this? ${page}`);

  // The model reads Markdown, never the envelope.
  expect(turns[1].messages.at(-1)).toEqual({
    role: "tool",
    tool_call_id: "call_1",
    content: BODY,
  });
  // No links in the page text, so the fetched URL itself is the source.
  expect(metaOf(chunks).sources).toEqual([{ title: page, url: page }]);
});

test("a malformed answer is repaired before anything streams", async () => {
  const broken = ["TITLE: Draft", "", "Draft body."].join("\n");
  const { turns, providers } = script({ replies: [reply(broken)], fixes: [ANSWER] });
  const chunks = await run(providers);

  expect(turns).toHaveLength(2);
  const repair = contentText(turns[1].messages.at(-1)?.content ?? "");
  expect(repair).toContain("Draft body.");
  expect(repair).toContain("FOLLOWUPS must list 2–3 questions");
  expect(tokens(chunks)).toBe(BODY);
  expect(metaOf(chunks).title).toBe("Additive increase");
});

test("chatter is repaired before anything streams", async () => {
  const chatty = [
    "TITLE: Additive increase",
    "FOLLOWUPS: How does loss cut the window? | Why probe every RTT?",
    "",
    "Let's break this down. Grow by one segment per RTT, halve on loss.",
  ].join("\n");
  const { turns, providers } = script({ replies: [reply(chatty)], fixes: [ANSWER] });
  const chunks = await run(providers);

  expect(turns).toHaveLength(2);
  const repair = contentText(turns[1].messages.at(-1)?.content ?? "");
  expect(repair).toContain("Prose opens with a windup");
  expect(tokens(chunks)).toBe(BODY);
});

test("prose style is judged on the answer, never on code or quotes", async () => {
  const body = (text: string) => `TITLE: x\nFOLLOWUPS: a? | b?\n\n${text}`;
  const windup = async (text: string) => (await validateAnswer(body(text))).errors.join();

  expect(await windup("Let's dive in. Grow by one segment per RTT.")).toContain("windup");
  expect(await windup("Great question. Grow by one segment per RTT.")).toContain("windup");
  expect(await windup("**Sure!** Grow by one segment per RTT.")).toContain("windup");
  expect(await windup("In this answer I cover growth. Grow by one per RTT.")).toContain("windup");
  expect(await windup("To understand why loss matters, watch the window.")).toContain("windup");
  // The windup can trail a soft opener; the whole first paragraph is fair game.
  expect(await windup("Congestion control is a signal problem. Here's how it works.")).toContain(
    "windup",
  );

  // Filler and plain prose pass: the gate is about the opening, not word choice.
  expect((await validateAnswer(body("It's important to note that halving costs."))).errors).toEqual([]);
  expect((await validateAnswer(body("Grow by one segment per RTT, halve on loss."))).errors).toEqual([]);
  expect(
    (await validateAnswer(body("```js\n// let's dive in, here's the thing\n```\n\nGrow by one per RTT.")))
      .errors,
  ).toEqual([]);
  expect(
    (await validateAnswer(body("> Let's dive in.\n\nGrow by one segment per RTT, halve on loss."))).errors,
  ).toEqual([]);
  expect(
    (await validateAnswer(body("## Signals\n\nLoss is the signal most stacks read."))).errors,
  ).toEqual([]);
});

test("repair exhaustion keeps a usable body", async () => {
  const broken = ["TITLE: Draft", "", "Draft body."].join("\n");
  const { turns, providers } = script({ replies: [reply(broken)], fixes: [broken, broken] });
  const chunks = await run(providers);

  expect(turns).toHaveLength(3);
  expect(tokens(chunks)).toBe("Draft body.");
  expect(metaOf(chunks).followups).toEqual([]);
});

test("alignment rewrites the body and leaves the header alone", async () => {
  const { turns, providers } = script({
    replies: [reply(ANSWER)],
    align: (body) => reply(body.replace("Grow by", "Growth happens")),
  });
  const chunks = await run(providers);

  expect(turns).toHaveLength(1);
  expect(tokens(chunks)).toBe("Growth happens one segment per RTT, halve on loss.");
  expect(metaOf(chunks)).toMatchObject({
    title: "Additive increase",
    followups: ["How does loss cut the window?", "Why probe every RTT?"],
  });
});

test("a failed alignment keeps the pre-align draft", async () => {
  const { turns, providers } = script({ replies: [reply(ANSWER)], align: () => reply("") });
  const chunks = await run(providers);

  expect(turns).toHaveLength(1);
  expect(tokens(chunks)).toBe(BODY);
  expect(lastEvents()).toContainEqual({
    name: "align.failed",
    at: expect.any(Number),
    attrs: { error: "empty reply" },
  });
});

test("alignment that changes the links is ignored", async () => {
  const { providers } = script({
    replies: [reply(ANSWER)],
    align: (body) => reply(`${body} [x](https://evil.example)`),
  });
  const chunks = await run(providers);

  expect(tokens(chunks)).toBe(BODY);
  expect(lastEvents()).toContainEqual({
    name: "align.rejected",
    at: expect.any(Number),
    attrs: { errors: ["Alignment changed the URLs"] },
  });
});

test("an answer with no body fails after repairs", async () => {
  const headerOnly = "TITLE: Draft\nFOLLOWUPS: One? | Two?\n\n";
  const { providers } = script({ replies: [reply(headerOnly)], fixes: [headerOnly, headerOnly] });

  await expect(run(providers)).rejects.toThrow("Empty answer");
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
      context: { ancestors: [], current: { origin: { question: "Q" }, markdown: "" } },
      fallbackTitle: "Q",
      sessionId: "session_1",
    },
    { streamMode: "custom", signal: controller.signal },
  );
  const drain = async () => {
    for await (const _chunk of events) void _chunk;
  };
  await expect(drain()).rejects.toThrow();
});

test("validation defers to the real math and mermaid runtimes", async () => {
  expect((await validateAnswer(ANSWER)).errors).toEqual([]);
  expect((await validateAnswer("TITLE: x\n\nBody")).errors).toContain("FOLLOWUPS must list 2–3 questions");
  expect((await validateAnswer("TITLE: x\nFOLLOWUPS: a? | b?\n\nBody", new Set(), true)).errors).toContain(
    "FOLLOWUPS must list 3–5 questions",
  );
  expect((await validateAnswer("FOLLOWUPS: a? | b?\n\nBody")).errors).toContain("TITLE is missing");
  expect(
    (await validateAnswer("TITLE: x\nFOLLOWUPS: a? | b?\n\n```js\nx")).errors,
  ).toContain("Unclosed code fence");
  expect(
    (await validateAnswer("TITLE: x\nFOLLOWUPS: a? | b?\n\n[bad](javascript:alert(1))")).errors.join(),
  ).toContain("not HTTP(S)");
  expect(
    (await validateAnswer("TITLE: x\nFOLLOWUPS: a? | b?\n\n$\\frac{1}$")).errors.join(),
  ).toContain("Math error");
  expect(
    (await validateAnswer("TITLE: x\nFOLLOWUPS: a? | b?\n\n```mermaid\nnot a diagram\n```")).errors.join(),
  ).toContain("Mermaid error");
  expect(
    (await validateAnswer(["TITLE: x", "FOLLOWUPS: a? | b?", "", "```md", "# heading", "```"].join("\n"))).errors,
  ).toContain("Answer is wrapped in one code block");
  expect(
    (await validateAnswer("TITLE: x\nFOLLOWUPS: a? | b?\n\n[ok](https://nope.example)", EVIDENCE_URLS)).errors.join(),
  ).toContain("not in the search results");

  const validRich = [
    "TITLE: x",
    "FOLLOWUPS: a? | b?",
    "",
    "Inline $a^2$ and:",
    "",
    "```mermaid",
    "graph TD",
    "  A-->B",
    "```",
  ].join("\n");
  expect((await validateAnswer(validRich)).errors).toEqual([]);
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
