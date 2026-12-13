import { expect, test, type Page } from "@playwright/test";
import { parseEvents, type Node as BurrowNode } from "@burrowai/types";
import { contentText, providerCacheControl } from "../apps/api/src/llm.ts";
import { SYSTEM_PROMPT, VOICE_REMINDER_PROMPT } from "../apps/api/src/prompts.ts";
import { clearProviders, readProviderRow, readSpans, readTraces, resetDemoBurrow } from "./db.ts";
import { burrowNodes, open, signIn } from "./helpers.ts";
import {
  isAnswerReviewCall,
  isProviderVerifyCall,
  pastDeadline,
  startMockProvider,
  toolCallReply,
  PROVIDER_VERIFY_REPLY,
  type MockCall,
  type MockProvider,
  type MockReply,
  type MockResult,
} from "./mock-provider.ts";

test("OpenRouter Claude requests opt into prompt caching", () => {
  expect(
    providerCacheControl({
      baseUrl: "https://openrouter.ai/api/v1",
      model: "anthropic/claude-haiku-5.5",
      apiKey: KEY,
    }),
  ).toEqual({ type: "ephemeral" });
  expect(
    providerCacheControl({
      baseUrl: "https://openrouter.ai/api/v1",
      model: "openai/gpt-5.6",
      apiKey: KEY,
    }),
  ).toBeUndefined();
  expect(
    providerCacheControl({
      baseUrl: "https://api.openai.com/v1",
      model: "anthropic/claude-haiku-5.5",
      apiKey: KEY,
    }),
  ).toBeUndefined();
});

const CHAT_MODEL = "mock/chat";
const SEARCH_MODEL = "mock/search";
const KEY = "sk-test-secret";
const QUESTION = "How does additive increase work?";
const BODY = "Additive increase adds one segment per RTT, then halves on loss.";
const REVIEW = JSON.stringify({
  title: "Additive increase and loss",
  followups: ["Why halve on loss?", "When does CUBIC win?"],
  blockingIssues: [],
  minorIssues: [],
  revisionSummary: "",
});
const EVIDENCE = [
  "# Search results",
  "",
  "Additive increase adds one segment per RTT. See https://one.example/tcp",
  "Duplicate: https://one.example/tcp",
  "Cubic source: https://two.example/cubic",
  "Trailing punctuation https://three.example/page.",
].join("\n");

let provider: MockProvider;
let baseUrl = "";
let chatCount = 0;

const resetTurns = () => {
  provider.reset();
  chatCount = 0;
};

const useReply = (reply: MockReply) => provider.setReply(reply);

const wantsTool = (call: MockCall) =>
  Boolean(call.tools?.some((tool) => tool.function?.name === "web_search")) &&
  !call.messages.some((message) => message.role === "tool");

// Search calls are identified by the extractor fields, LLM turns by their absence.
const defaultReply = (): MockReply => (call) => {
  if (call.maxResults !== undefined) return { content: EVIDENCE };
  if (isProviderVerifyCall(call)) return PROVIDER_VERIFY_REPLY;
  if (isAnswerReviewCall(call)) return { content: REVIEW };
  if (wantsTool(call)) return toolCallReply("additive increase");
  return { content: BODY };
};

test.beforeAll(async () => {
  provider = await startMockProvider({ latencyMs: 0 });
  baseUrl = provider.url;
});

test.afterAll(() => provider.close());

test.beforeEach(() => {
  resetDemoBurrow();
  resetTurns();
  useReply(defaultReply());
});

async function connect(page: Page, kind: "model" | "search") {
  const response = await page.request.post(`/api/settings/${kind}`, {
    data: { baseUrl, model: kind === "search" ? SEARCH_MODEL : CHAT_MODEL, apiKey: KEY },
  });
  expect(response.ok()).toBe(true);
  // The verification call is not part of the run under test.
  resetTurns();
}

async function ask(page: Page, question = QUESTION, parentId = "node_root") {
  const response = await page.request.post("/api/ask", {
    data: { parentId, origin: { question } },
  });
  expect(response.ok()).toBe(true);
  return parseEvents(await response.text());
}

test("model setup verifies before save and never returns the key", async ({ page }) => {
  await signIn(page);
  const seeded = readProviderRow();
  const invalid = '{"error":{"message":"Invalid API key"}}';
  useReply(() => ({ status: 401, raw: invalid }));

  const rejected = await page.request.post("/api/settings/model", {
    data: { baseUrl, model: "mock/bad", apiKey: "sk-bad" },
  });
  expect(rejected.status()).toBe(400);
  expect(((await rejected.json()) as { error: string }).error).toBe(invalid);
  // Verification asks for a small JSON object, not free text.
  expect(provider.calls.at(-1)?.responseFormat).toMatchObject({
    type: "json_schema",
    json_schema: { name: "provider_check" },
  });

  // Reachable but text-only is refused: structured output is an invariant.
  useReply(() => ({ content: "ready" }));
  const unstructured = await page.request.post("/api/settings/model", {
    data: { baseUrl, model: "mock/text", apiKey: "sk-text" },
  });
  expect(unstructured.status()).toBe(400);
  expect(((await unstructured.json()) as { error: string }).error).toBe(
    "Provider did not return structured output",
  );

  // A failed verification never overwrites the stored provider.
  const unchanged = readProviderRow();
  expect(unchanged?.model_base_url).toBe(seeded?.model_base_url);
  expect(unchanged?.model_name).toBe(seeded?.model_name);

  useReply(defaultReply());
  await connect(page, "model");

  const text = await (await page.request.get("/api/settings")).text();
  expect(text).not.toContain(KEY);
  const settings = JSON.parse(text) as {
    model: { configured: boolean; model: string; baseUrl: string };
  };
  expect(settings.model).toMatchObject({ configured: true, model: CHAT_MODEL, baseUrl });

  const row = readProviderRow();
  expect(row?.model_base_url).toBe(baseUrl);
  expect(Buffer.from(row!.model_api_key_enc!).toString()).not.toContain(KEY);
});

test("every model call identifies the app", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  await ask(page);

  expect(provider.calls.length).toBeGreaterThan(0);
  for (const call of provider.calls) {
    expect(call.title).toBe("BurrowAI");
    expect(call.userAgent).toBe("BurrowAI");
    expect(call.referer).toMatch(/^https?:\/\//);
  }
});

test("a configured model is not health-checked at login", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  useReply(() => ({ status: 500, raw: "down" }));

  expect((await page.request.get("/api/auth/me")).ok()).toBe(true);
  expect(provider.calls).toHaveLength(0);
});

test("an ask without a model fails clearly", async ({ page }) => {
  await signIn(page);
  clearProviders();

  const events = await ask(page);
  const done = events.at(-1);
  if (done?.type !== "node.error") throw new Error("expected an error event");
  expect(done.node.status).toBe("failed");
  expect(done.node.error).toContain("Model not configured");
  expect(provider.calls).toHaveLength(0);
});

test("an empty provider reply names the shape on the failed node", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");

  const cases: { question: string; reply: MockResult; error: string }[] = [
    {
      question: "zzemptyreply",
      reply: { message: { content: "" } },
      error: "Model returned an empty reply",
    },
    {
      question: "zzreasoning",
      reply: { message: { content: "", reasoning: "thinking" } },
      error: "The model returned reasoning but no text",
    },
    {
      question: "zzrefusal",
      reply: { message: { content: "", refusal: "I cannot help" } },
      error: "Provider refused to answer",
    },
  ];

  for (const item of cases) {
    useReply(() => item.reply);
    const events = await ask(page, item.question);
    const done = events.at(-1);
    if (done?.type !== "node.error") {
      throw new Error(`expected an error event for ${item.question}`);
    }
    expect(done.node.status).toBe("failed");
    expect(done.node.error).toBe(item.error);

    // Three consecutive empty replies open the model circuit; a healthy turn
    // resets it so the next case and the next test start closed.
    useReply(defaultReply());
    await ask(page, "healthy turn");
  }
});

test("a truncated reply is named as truncation, not invalid JSON", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  useReply((call) =>
    isAnswerReviewCall(call) ? { content: REVIEW } : { content: BODY, finishReason: "length" },
  );

  const events = await ask(page);
  const done = events.at(-1);
  if (done?.type !== "node.error") throw new Error("expected an error event");
  expect(done.node.status).toBe("failed");
  expect(done.node.error).toBe("Model reply was truncated");

  // Restore a healthy provider before the next test.
  useReply(defaultReply());
  await ask(page, "healthy turn");
});

test("an answer in another language fails instead of shipping", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  // The provider ignores the language rule. The body is substantial but Russian.
  const russianBody =
    "Окно растёт на один сегмент за RTT и уменьшается вдвое при потере пакета.";
  useReply((call) =>
    isProviderVerifyCall(call) ? PROVIDER_VERIFY_REPLY : { content: russianBody },
  );

  const events = await ask(page, "What is a deadlock?");
  const done = events.at(-1);
  if (done?.type !== "node.error") throw new Error("expected an error event");
  expect(done.node.status).toBe("failed");
  expect(done.node.error).toContain("must be written in the language of the question");
  // Nothing junk was ever answered, so no settled card carries it.
  expect(events.some((event) => event.type === "node.done")).toBe(false);
});

test("array content is read as the answer", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  useReply((call) =>
    isAnswerReviewCall(call)
      ? { content: REVIEW }
      : { message: { content: [{ type: "text", text: BODY }] } },
  );

  const events = await ask(page);
  const done = events.at(-1);
  if (done?.type !== "node.done") throw new Error("expected a done event");
  expect(done.node.status).toBe("answered");
  expect(done.node.markdown).toContain(BODY);
});

test("the critic owns the header while the generator stays free-form", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  useReply((call) => (isAnswerReviewCall(call) ? { content: REVIEW } : { content: BODY }));

  const events = await ask(page);
  const done = events.at(-1);
  if (done?.type !== "node.done") throw new Error("expected a done event");
  const meta = events.find((event) => event.type === "node.meta");
  if (meta?.type !== "node.meta") throw new Error("no meta");
  expect(meta.title).toBe("Additive increase and loss");
  expect(meta.followups).toEqual(["Why halve on loss?", "When does CUBIC win?"]);
  expect(done.node.markdown).toBe(BODY);
  expect(done.node.status).toBe("answered");

  const generator = provider.calls.find(
    (call) => call.maxResults === undefined && !isAnswerReviewCall(call),
  );
  const review = provider.calls.find(isAnswerReviewCall);
  expect(generator?.responseFormat).toBeUndefined();
  expect(review?.responseFormat).toMatchObject({
    type: "json_schema",
    json_schema: { name: "answer_review_child" },
  });
});

test("the model calls web_search and answers from the raw results verbatim", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  await connect(page, "search");

  const events = await ask(page, QUESTION, "node_why");
  const done = events.at(-1);
  if (done?.type !== "node.done") throw new Error("no terminal event");
  expect(done.node.status).toBe("answered");

  const meta = events.find((event) => event.type === "node.meta");
  if (meta?.type !== "node.meta") throw new Error("no meta");
  expect(meta.title).toBe("Additive increase and loss");
  expect(meta.followups).toEqual(["Why halve on loss?", "When does CUBIC win?"]);
  // A query is not a source; links inside the scraped body are page furniture.
  expect(meta.sources).toEqual([]);

  const body = events.flatMap((event) => (event.type === "node.token" ? [event.text] : [])).join("");
  expect(body).toBe(BODY);
  expect(events.flatMap((event) => (event.type === "node.progress" ? [event.line] : []))).toEqual([
    "Writing the card…",
    "Searching the web…",
    "Writing the card…",
    "Reviewing the thread…",
  ]);

  const search = provider.calls.find((call) => call.maxResults !== undefined);
  const chat = provider.calls.filter((call) => call.maxResults === undefined);

  // One tool call is one query, outside the LLM session and transcript.
  expect(search?.authorization).toBe(`Bearer ${KEY}`);
  expect(search?.session).toBeUndefined();
  expect(search?.bodySession).toBeUndefined();
  expect(search?.messages).toEqual([{ role: "user", content: "additive increase" }]);
  expect(search?.messages[0].content).not.toContain("TCP avoids collapse");

  // One session id for every LLM call in the run: two drafts and the review.
  expect(chat).toHaveLength(3);
  expect(chat[0].session).toBeTruthy();
  expect(chat[1].session).toBe(chat[0].session);
  expect(chat[2].session).toBe(chat[0].session);
  expect(chat[0].bodySession).toBe(chat[0].session);
  expect(chat[1].bodySession).toBe(chat[0].session);
  // The generator is free-form; only the critic asks for a schema.
  expect(chat[0].responseFormat).toBeUndefined();
  expect(chat[1].responseFormat).toBeUndefined();
  expect(chat[2].responseFormat).toMatchObject({
    type: "json_schema",
    json_schema: { name: "answer_review_child" },
  });

  // First turn: system, one user/assistant pair per ancestor, then the ask.
  const firstTurn = chat[0].messages;
  expect(firstTurn.map((message) => message.role)).toEqual([
    "system",
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
  ]);
  expect(firstTurn[0].content.startsWith(SYSTEM_PROMPT)).toBe(true);
  expect(firstTurn[0].content).toContain("web_search");
  expect(firstTurn[1].content).toContain("How does TCP congestion control work?");
  expect(firstTurn[2].content).toContain("TCP avoids collapse");
  expect(firstTurn[3].content).toContain("Why does slow start double per RTT?");
  expect(firstTurn[4].content).toContain("Each ACK acknowledges two segments");
  // Siblings stay out of the transcript.
  expect(contentText(firstTurn[1].content)).not.toContain("CUBIC's cubic growth");
  expect(contentText(firstTurn.at(-1)?.content ?? "")).toBe(
    `${QUESTION}\n\n${VOICE_REMINDER_PROMPT}`,
  );
  expect(chat[0].tools?.map((tool) => tool.function?.name)).toEqual(["web_search"]);

  // Second turn carries the assistant tool call and the raw response as a tool result.
  const answerTurn = chat[1].messages;
  expect(answerTurn.map((message) => message.role)).toEqual([
    "system",
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
    "assistant",
    "tool",
    "user",
  ]);
  expect(answerTurn[1].content).toBe(firstTurn[1].content);
  expect(answerTurn[6].tool_calls?.[0]?.function.name).toBe("web_search");
  expect(answerTurn[7]).toEqual({ role: "tool", tool_call_id: "call_search", content: EVIDENCE });

  const saved = (await burrowNodes(page)).find((node) => node.origin.question === QUESTION);
  expect(saved?.status).toBe("answered");
  expect(saved?.markdown).toBe(BODY);
  expect(saved?.sources).toEqual(meta.sources);
});

test("a failed search still answers", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  await connect(page, "search");
  useReply((call) => {
    if (call.maxResults !== undefined) return { status: 500, raw: "search down" };
    if (isAnswerReviewCall(call)) return { content: REVIEW };
    if (wantsTool(call)) return toolCallReply("additive increase");
    return { content: BODY };
  });

  const events = await ask(page);
  const meta = events.find((event) => event.type === "node.meta");
  if (meta?.type !== "node.meta") throw new Error("no meta");
  expect(meta.sources).toEqual([]);
  expect(
    events.some((event) => event.type === "node.progress" && event.line.includes("Search failed")),
  ).toBe(true);
  expect(events.at(-1)?.type).toBe("node.done");
});

test("a static failure bounces with the draft and the exact issue", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  const chattyBody = `Let's break this down. ${BODY}`;
  let draftCount = 0;
  useReply((call) => {
    if (isAnswerReviewCall(call)) return { content: REVIEW };
    draftCount += 1;
    return { content: draftCount === 1 ? chattyBody : BODY };
  });

  const events = await ask(page);
  const meta = events.find((event) => event.type === "node.meta");
  if (meta?.type !== "node.meta") throw new Error("no meta");
  expect(meta.title).toBe("Additive increase and loss");

  const drafts = provider.calls.filter(
    (call) => call.maxResults === undefined && !isAnswerReviewCall(call),
  );
  expect(drafts).toHaveLength(2);
  expect(drafts[1].messages.at(-2)).toMatchObject({ role: "assistant", content: chattyBody });
  const revision = drafts[1].messages.at(-1)?.content ?? "";
  expect(revision).not.toContain(chattyBody);
  expect(revision).toContain("windup");
  expect(
    events.flatMap((event) => (event.type === "node.token" ? [event.text] : [])).join(""),
  ).toBe(BODY);
});

test("the trace stores the full conversation, reply, and reasoning", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  const reasoning = "Weighing the wording before answering.";
  useReply((call) =>
    isAnswerReviewCall(call)
      ? { content: REVIEW }
      : { message: { content: BODY, reasoning } },
  );

  const events = await ask(page);
  const done = events.at(-1);
  if (done?.type !== "node.done") throw new Error("expected a done event");
  const [run] = readTraces(done.node.id);
  const modelSpan = readSpans(run.trace_id).find((span) => span.name === "model.call");
  if (!modelSpan) throw new Error("no model.call span");
  // Cache telemetry: the provider's cached-token count is stored beside usage.
  expect(JSON.parse(modelSpan.attrs_json)).toMatchObject({ prompt: 1200, cached: 1000 });
  const spanEvents = JSON.parse(modelSpan.events_json) as {
    name: string;
    attrs: Record<string, string>;
  }[];
  const requestEvent = spanEvents.find((event) => event.name === "model.request");
  const responseEvent = spanEvents.find((event) => event.name === "model.response");
  if (!requestEvent || !responseEvent) throw new Error("no conversation trace");

  const tracedMessages = JSON.parse(requestEvent.attrs.messages) as {
    role: string;
    content: unknown;
  }[];
  expect(contentText(tracedMessages.at(-1)?.content)).toBe(
    `${QUESTION}\n\n${VOICE_REMINDER_PROMPT}`,
  );
  expect(JSON.parse(responseEvent.attrs.reply)).toMatchObject({ content: BODY });
  expect(responseEvent.attrs.reasoning).toBe(reasoning);
});

test("bad credentials surface verbatim without a retry", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  const invalid = '{"error":{"message":"Invalid API key"}}';
  useReply(() => ({ status: 401, raw: invalid }));

  const events = await ask(page);
  const done = events.at(-1);
  if (done?.type !== "node.error") throw new Error("expected an error event");
  expect(done.node.status).toBe("failed");
  expect(done.node.error).toBe(invalid);
  expect(provider.calls).toHaveLength(1);
});

test("a transient provider error is retried once", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  useReply((call) => {
    if (isAnswerReviewCall(call)) return { content: REVIEW };
    chatCount += 1;
    return chatCount === 1 ? { status: 500, raw: "upstream" } : { content: BODY };
  });

  const events = await ask(page);
  expect(events.at(-1)?.type).toBe("node.done");
  // One failed attempt, its retry, then the critic.
  expect(provider.calls).toHaveLength(3);
});

test("a model call that outlives its deadline fails the node", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  useReply(() => ({ content: BODY, delay: pastDeadline() }));

  const events = await ask(page);
  const done = events.at(-1);
  if (done?.type !== "node.error") throw new Error("expected an error event");
  expect(done.node.error).toBe("Model timed out");
  expect(provider.calls).toHaveLength(1);
});

test("stop settles a running node stopped", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  useReply(() => ({ content: BODY, delay: 800 }));

  const started = page.request.post("/api/ask", {
    data: { parentId: "node_root", origin: { question: "Stop me" } },
  });
  let pending: BurrowNode | undefined;
  for (let attempt = 0; attempt < 60 && !pending; attempt++) {
    await page.waitForTimeout(50);
    pending = (await burrowNodes(page)).find(
      (node) => node.origin.question === "Stop me" && node.status === "pending",
    );
  }
  if (!pending) throw new Error("no pending node");

  await page.request.post(`/api/nodes/${pending.id}/cancel`);
  const events = parseEvents(await (await started).text());
  const done = events.at(-1);
  if (done?.type !== "node.error") throw new Error("expected a terminal event");
  expect(done.node.status).toBe("stopped");

  // A stop is a cancelled trace, not an error.
  const stoppedId = pending.id;
  await expect.poll(() => readTraces(stoppedId)[0]?.status).toBe("cancelled");
});

test("a long branch keeps every root-to-leaf ancestor in the prompt", async ({ page }) => {
  await signIn(page);
  await connect(page, "model");
  // Each answer names its level, so the transcript is traceable end to end.
  useReply((call) => {
    if (isAnswerReviewCall(call)) {
      const reviewPrompt = contentText(call.messages.at(-1)?.content);
      const question = reviewPrompt.split("What the card answers:\n")[1]?.split("\n\n")[0] ?? "";
      return {
        content: JSON.stringify({
          title: `Answer ${question}`,
          followups: ["What next?", "Why?"],
          blockingIssues: [],
          minorIssues: [],
          revisionSummary: "",
        }),
      };
    }
    const ask = contentText(call.messages.at(-1)?.content).split("\n\n<this-card>")[0];
    return { content: `Marker ${ask}. The window grows one segment per round trip.` };
  });

  let parentId = "node_root";
  const levels = ["level one", "level two", "level three"];
  for (const level of levels) {
    const events = await ask(page, level, parentId);
    const pending = events[0];
    if (pending.type !== "node.pending") throw new Error("no pending event");
    parentId = pending.node.id;
  }

  resetTurns();
  await ask(page, "level four", parentId);

  const lastDraftCall = provider.calls
    .filter((call) => call.maxResults === undefined && !isAnswerReviewCall(call))
    .at(-1);
  const transcript = (lastDraftCall?.messages ?? [])
    .map((message) => contentText(message.content))
    .join("\n");
  const needles = ["TCP avoids collapse", ...levels.map((level) => `Marker ${level}.`)];
  const positions = needles.map((needle) => transcript.indexOf(needle));
  expect(positions.every((at) => at >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  // Siblings never enter the branch transcript.
  expect(transcript).not.toContain("CUBIC's cubic growth");
});

test("the settings sheet surfaces the saved provider and keeps the key write-only", async ({
  page,
}) => {
  // A name the seeded provider does not already show, so the wait is real.
  const uiModel = "mock/ui";
  const seeded = readProviderRow();
  await open(page);
  await page.getByTestId("open-settings").click();
  await page.getByTestId("settings-section-providers").click();

  // URL and model come back in plain text; the key never does.
  await expect(page.getByTestId("model-base-url")).toHaveValue(seeded?.model_base_url ?? "");
  await expect(page.getByTestId("model-model")).toHaveValue(seeded?.model_name ?? "");
  await expect(page.getByTestId("model-api-key")).toHaveCount(0);
  await expect(page.getByTestId("model-key-saved")).toBeVisible();

  // Keeping the key: point at this spec's mock, change the model, save.
  await page.getByTestId("model-base-url").fill(baseUrl);
  await page.getByTestId("model-model").fill(uiModel);
  await page.getByTestId("model-save").click();
  await expect(page.getByTestId("model-model")).toHaveValue(uiModel);
  await expect(page.getByTestId("model-status")).toHaveText("Connected");
  expect(readProviderRow()?.model_api_key_enc).not.toBeNull();

  // Replacing the key is a deliberate step; a bad one keeps the stored config.
  useReply(() => ({ status: 401, raw: '{"error":{"message":"Invalid API key"}}' }));
  await page.getByTestId("model-key-replace").click();
  await expect(page.getByTestId("model-api-key")).toBeFocused();
  await page.getByTestId("model-api-key").fill("sk-bad");
  await page.getByTestId("model-save").click();
  await expect(page.getByTestId("model-error")).toContainText("Invalid API key");
  await expect(page.getByTestId("model-status")).toHaveText("Connected");

  // A blank key keeps the stored one, so only the changed fields are needed.
  useReply(defaultReply());
  await page.getByTestId("model-api-key").fill("");
  await page.getByTestId("model-model").fill("mock/updated");
  await page.getByTestId("model-save").click();
  await expect(page.getByTestId("model-model")).toHaveValue("mock/updated");
  await expect(page.getByTestId("model-api-key")).toHaveCount(0);
  const stored = readProviderRow();
  expect(stored?.model_name).toBe("mock/updated");
  expect(stored?.model_api_key_enc).not.toBeNull();
});
