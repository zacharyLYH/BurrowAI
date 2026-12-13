import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { contentText } from "../apps/api/src/llm.ts";
import { CARD_MODE_ROOT_PROMPT } from "../apps/api/src/prompts.ts";
import { titleFromAsk, type RecapScript } from "@burrowai/types";

export type MockToolCall = { id: string; function: { name: string; arguments: string } };
export type MockMessage = {
  role: string;
  content: string;
  tool_calls?: MockToolCall[];
  tool_call_id?: string;
};
export type MockCall = {
  messages: MockMessage[];
  bodySession?: string;
  session?: string;
  authorization?: string;
  title?: string;
  referer?: string;
  userAgent?: string;
  tools?: { function?: { name?: string } }[];
  maxResults?: number;
  responseFormat?: Record<string, unknown>;
};
export type MockResult = {
  status?: number;
  content?: string;
  message?: Record<string, unknown>;
  raw?: string;
  delay?: number;
  toolCalls?: MockToolCall[];
  finishReason?: string;
};
export type MockReply = (call: MockCall) => MockResult;

// A delay that outlives the API's model deadline, whatever the suite sets it to.
export const pastDeadline = () => Number(process.env.LLM_TIMEOUT_MS ?? 10_000) + 1_000;

export type MockProvider = {
  url: string;
  calls: MockCall[];
  assetHits: string[];
  reset: () => void;
  setReply: (reply?: MockReply) => void;
  close: () => Promise<void>;
};

// Tiny real files: enough for magic-byte verification and a rendered thumbnail.
export const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
export const PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF");
const HTML = Buffer.from("<!doctype html><title>Page</title><p>Read me</p>");

export const assetUrl = (providerUrl: string, path: string) =>
  new URL(path, providerUrl).href;

export const MOCK_PROVIDER_PORT = 9393;
export const MOCK_PROVIDER_ORIGIN = `http://127.0.0.1:${MOCK_PROVIDER_PORT}`;
export const MOCK_PROVIDER_URL = `${MOCK_PROVIDER_ORIGIN}/v1`;
export const MOCK_API_KEY = "test-key";

export type ProviderCall = { system: string; user: string };

// Count calls across the process boundary for the round-limit test.
export const mockProviderCalls = async () =>
  (await (await fetch(`${MOCK_PROVIDER_ORIGIN}/calls`)).json()) as ProviderCall[];

export const resetMockProvider = () =>
  fetch(`${MOCK_PROVIDER_ORIGIN}/reset`, { method: "POST" });

// The recap writer must clear the hard budget in the product's shape: Mira
// asks, Theo answers high level first, one optional follow-up per idea.
const RECAP_QA: ReadonlyArray<readonly [question: string, answer: string]> = [
  [
    "So what is TCP actually doing when the network gets busy?",
    "It probes for room, then backs off the moment loss shows up. The window grows as acknowledgements come back and shrinks when a packet disappears. That is the whole bargain: probe until something breaks, then treat the break as a message that the pipe is full. TCP is not measuring the pipe directly. It reads loss as pressure, and the window is how it turns that reading into a slower sending rate. Everything else in congestion control is decoration around that loop. The size of the window is the only lever it has.",
  ],
  [
    "Wait, why does the window double every round trip in slow start?",
    "Because one acknowledgement covers two segments once the pipe is full, so each ACK grows the window by one. A full round trip of ACKs therefore doubles it. The name is misleading: nothing starts slowly in the sense of a slow rate. It starts carefully and then compounds, which is why it feels fast until the first loss lands. That first loss ends slow start and hands the connection to congestion avoidance, where growth gets much more cautious.",
  ],
  [
    "And that is when CUBIC takes over?",
    "On long fat networks, yes. CUBIC refills the window along a cubic curve after a loss, so it recovers faster when the bandwidth-delay product is large. On a short link the curve barely matters, because the window refills before the shape of the curve shows. The point is that the right growth shape depends on how much pipe you are trying to fill. A long fat network leaves a lot of pipe empty after a loss, and CUBIC is built to fill it back in.",
  ],
  [
    "So is QUIC just TCP with a different name?",
    "No, the congestion ideas are deliberately familiar. QUIC reuses Reno and CUBIC, but runs them in userspace, so a new algorithm ships with the application instead of waiting on a kernel release. What changes around the algorithm matters more. Packet numbers, stream-level blocking and connection migration all sit outside the control loop, and each one removes a problem TCP had to live with. The control loop is the same; the plumbing around it is new. That split is why a browser can race QUIC beside TCP and keep whichever handshake wins.",
  ],
  [
    "What do packet numbers change about loss detection?",
    "TCP can get confused when an acknowledgement goes missing. It cannot tell whether the ACK or the packet was lost, so it sometimes waits for a timeout before reacting. QUIC numbers packets that never repeat, so it can see the gap and react without guessing. The congestion response is similar, but the detection is cleaner and faster. That matters most on a lossy path, where acknowledgements go missing often enough that TCP spends its time waiting instead of sending.",
  ],
  [
    "And head-of-line blocking, is that the same story?",
    "Related, but at a different layer. In TCP one lost packet stalls the whole connection, so every multiplexed request waits behind it. QUIC moves that queue to the stream level, so only the stream that lost data stalls. The connection keeps making progress on everything else, which is why a single loss hurts less. It does not make loss free, it just stops one stream from taxing all the others. That is the difference between a shared queue and a per-stream one.",
  ],
  [
    "Last one, what happens when my phone switches from Wi-Fi to cellular?",
    "A TCP connection is tied to the address pair, so the switch usually breaks it and you start over. QUIC identifies the connection by an ID, so it can migrate and keep the congestion state it already earned. That is the quiet payoff of the whole design: the connection survives the network changing underneath it. The card on migration is where this goes from a neat trick to a real mobile win. You keep your window instead of paying for a new handshake.",
  ],
];

export const recapScript = (marker = ""): RecapScript => ({
  title: "TCP and QUIC, side by side",
  turns: RECAP_QA.flatMap(([question, answer], index) => [
    { speaker: "mira" as const, text: index === 0 && marker ? `${marker} ${question}` : question },
    { speaker: "theo" as const, text: answer },
  ]),
});

const RICH_BODY = [
  "## Signals",
  "",
  "Congestion shows up three ways:",
  "",
  "- loss",
  "- delay",
  "- explicit marks",
  "",
  "| signal | cost |",
  "| --- | --- |",
  "| loss | late |",
  "| delay | noisy |",
  "",
  "- [x] probe the pipe",
  "- [ ] back off",
  "",
  "~~dropped~~ and `inline code` and [a link](https://example.com/read).",
  "",
  "```js",
  "const window = min(cwnd, rwnd);",
  "```",
  "",
  "Inline math $a^2 + b^2 = c^2$ and a block:",
  "",
  "$$",
  "\\int_0^1 x^2 dx = \\frac{1}{3}",
  "$$",
  "",
  "```mermaid",
  "graph TD",
  "  A[probe] --> B[grow]",
  "  B --> C[loss]",
  "```",
  "",
  "![diagram](/diagram.svg)",
  "",
  "<script>alert('xss')</script>",
].join("\n");

const lastUserMessageText = (messages: MockMessage[]) =>
  contentText(messages.filter((message) => message.role === "user").at(-1)?.content);

// The writer says it with the root card mode; the critic says it in its
// follow-up rule. Both need the wider root follow-up list.
const isRootPromptCall = (call: MockCall) => {
  const systemText = contentText(
    call.messages.find((message) => message.role === "system")?.content,
  );
  return (
    systemText.includes(CARD_MODE_ROOT_PROMPT) ||
    systemText.includes("For an opening question")
  );
};

const textBetween = (text: string, start: string, end: string) => {
  const startAt = text.indexOf(start);
  const endAt = text.indexOf(end, startAt + start.length);
  return startAt === -1 || endAt === -1 ? "" : text.slice(startAt + start.length, endAt);
};

// Provider setup asks a model to prove structured output before the API saves
// it, so every scripted reply has to answer this one turn.
export const PROVIDER_VERIFY_REPLY: MockResult = { content: '{"ready":"ready"}' };
export const isProviderVerifyCall = (call: MockCall) =>
  lastUserMessageText(call.messages) === 'Reply with JSON: {"ready":"ready"}';

// The critic is the only structured answer call, so its system prompt is the
// reliable way to tell it apart from the free-form generator.
export const isAnswerReviewCall = (call: MockCall) =>
  contentText(call.messages.find((message) => message.role === "system")?.content).includes(
    "## Card critic",
  );

type MockAnswer = { title: string; followups: string[]; body: string };

const answerFor = (ask: string, isRoot = false): MockAnswer => {
  // zztitle proves the burrow follows the critic's title, not the question.
  const title = ask.includes("zztitle")
    ? "Congestion signals"
    : // Attachment blocks follow the question on later lines; a title is one line.
      titleFromAsk(ask.split("\n")[0]) || "Untitled";
  const followups = isRoot
    ? ["Why double per RTT?", "When does CUBIC win?", "Where does delay fit?"]
    : ["Why double per RTT?", "When does CUBIC win?"];
  if (ask.includes("zzempty")) return { title, followups, body: "" };
  if (ask.includes("zzmd") || ask.includes("diagram and math")) {
    return { title, followups: ["Why probe?", "When back off?"], body: RICH_BODY };
  }
  return {
    title,
    followups,
    body: `${title} comes down to how the sender reads congestion signals, then when it backs off. Start with the signal, then the growth rule, then the failure case.`,
  };
};

const reviewReplyFor = (call: MockCall): MockResult => {
  const reviewPrompt = lastUserMessageText(call.messages);
  const question = textBetween(reviewPrompt, "What the card answers:\n", "\n\n");
  const body = textBetween(reviewPrompt, "<answer>\n", "\n</answer>");
  const sample = answerFor(question, isRootPromptCall(call));
  const blockingIssues: { failureClass: string; problem: string }[] = [];
  if (!body.trim()) {
    blockingIssues.push({ failureClass: "substance", problem: "Response is empty" });
  } else if ((body.match(/\S+/g) ?? []).length < 6) {
    blockingIssues.push({
      failureClass: "substance",
      problem: "Response is too short to say anything useful",
    });
  }
  return {
    content: JSON.stringify({
      title: sample.title,
      followups: sample.followups,
      blockingIssues,
      minorIssues: [],
      revisionSummary: blockingIssues.length
        ? "Fix the substance issue; do not ship an empty or fragmentary body."
        : "",
    }),
  };
};

// One tool call, shared by the default reply and specs that script it.
export const toolCallReply = (query: string): MockResult => ({
  content: "",
  toolCalls: [
    { id: "call_search", function: { name: "web_search", arguments: JSON.stringify({ query }) } },
  ],
});

// Scripted entirely from the request, like a model reading the ask. Markers are
// test-only; the browser never sends them.
const defaultMockReply = (latencyMs: number): MockReply => {
  // Keyed by session (the node id), not the ask text: a reused mock server must
  // still fail a brand-new node, while a retry of the same node recovers.
  const failedOnce = new Set<string>();
  return (call) => {
    const ask = lastUserMessageText(call.messages);
    const key = call.session ?? ask;
    // Provider setup now verifies structured output, not just reachability.
    if (isProviderVerifyCall(call)) return PROVIDER_VERIFY_REPLY;
    if (isAnswerReviewCall(call)) return reviewReplyFor(call);
    if (call.maxResults !== undefined) return { content: "Search results were unavailable." };
    if (ask.includes("zztimeout")) return { delay: pastDeadline() };
    if (ask.includes("zzemptyreply")) return { message: { content: "" } };
    const systemText = contentText(
      call.messages.find((message) => message.role === "system")?.content,
    );
    if (systemText.includes("## Recap writer") || systemText.includes("## Recap critic")) {
      const prompt = call.messages.map((message) => contentText(message.content)).join("\n");
      if (systemText.includes("## Recap critic")) {
        if (prompt.includes("zzrecapblock")) {
          return {
            content: JSON.stringify({
              issues: [
                {
                  severity: "blocker",
                  category: "grounding",
                  turn: 3,
                  problem: "Invented a TCP feature",
                  fix: "Remove the claim",
                },
              ],
            }),
          };
        }
        if (prompt.includes("zzrecapmajor3")) {
          return {
            content: JSON.stringify({
              issues: [
                {
                  severity: "major",
                  category: "synthesis",
                  turn: 2,
                  problem: "This summarizes instead of connecting",
                  fix: "Name the shared mechanism",
                },
              ],
            }),
          };
        }
        return { content: JSON.stringify({ issues: [] }) };
      }
      if (prompt.includes("zzrecapjsonfail")) {
        return { content: "Sure! Here is the recap you asked for." };
      }
      // Keeps the job in drafting long enough to screenshot its progress.
      if (prompt.includes("zzrecapslow")) {
        return { content: JSON.stringify(recapScript()), delay: 6000 };
      }
      if (prompt.includes("zzrecapbadjson") && !failedOnce.has("recap-repair")) {
        failedOnce.add("recap-repair");
        return { content: "not json" };
      }
      const marker = prompt.includes("zzttsalwaysfail")
        ? "zzttsalwaysfail"
        : prompt.includes("zzttsfail")
          ? "zzttsfail"
          : "";
      return { content: JSON.stringify(recapScript(marker)) };
    }
    if (ask.includes("zzreasoning")) return { message: { content: "", reasoning: "thinking" } };
    if (ask.includes("zzrefusal")) return { message: { content: "", refusal: "I cannot help" } };
    if (ask.includes("zzarray")) {
      return {
        message: {
          content: [
            {
              type: "text",
              text: answerFor(ask, isRootPromptCall(call)).body,
            },
          ],
        },
      };
    }

    const latency = ask.includes("zzslow") || ask.includes("double per RTT") ? 1500 : latencyMs;
    // The dedicated gap call is one extra model turn after the answer.
    if (ask.includes("## Gap")) {
      if (ask.includes("zzgapfail") && !failedOnce.has(key)) {
        failedOnce.add(key);
        return { status: 400, raw: "Gap model failed", delay: latency };
      }
      return {
        content:
          "Your prediction got the main idea. The answer adds the cost of backing off and the failure case.",
        delay: latency,
      };
    }
    if (ask.includes("zzfail") && !failedOnce.has(key)) {
      failedOnce.add(key);
      // 400 is not retried automatically, so the card fails once for real.
      return { status: 400, raw: "Model timed out", delay: latency };
    }
    const canSearch = call.tools?.some((tool) => tool.function?.name === "web_search");
    // A revision starts a fresh generation; the default fixture does not search
    // again, so bounce specs can script exactly what the second draft says.
    if (
      canSearch &&
      !ask.includes("## Revision") &&
      !call.messages.some((message) => message.role === "tool")
    ) {
      // Asking for a URL downloads that exact asset; a normal question reads the
      // fixture page so the default answer records a source.
      const target = /^https?:\/\/\S+$/.test(ask.trim())
        ? ask.trim()
        : "https://www.rfc-editor.org/rfc/rfc5681";
      return toolCallReply(target);
    }
    return {
      content: answerFor(ask, isRootPromptCall(call)).body,
      delay: latency,
    };
  };
};

const readBody = (request: import("node:http").IncomingMessage) =>
  new Promise<string>((resolve) => {
    let raw = "";
    request.on("data", (chunk) => (raw += chunk));
    request.on("end", () => resolve(raw));
  });

export async function startMockProvider(
  options: { port?: number; latencyMs?: number } = {},
): Promise<MockProvider> {
  const latency = options.latencyMs ?? Number(process.env.MOCK_LATENCY_MS ?? 500);
  const calls: MockCall[] = [];
  const assetHits: string[] = [];
  const sockets = new Set<Socket>();
  let reply = defaultMockReply(latency);

  const server = createServer(async (request, response) => {
    if (request.url === "/health") {
      response.writeHead(200).end("ok");
      return;
    }
    if (request.url === "/calls") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify(
          calls.map((call) => ({
            system: contentText(call.messages.find((message) => message.role === "system")?.content),
            user: lastUserMessageText(call.messages),
          })),
        ),
      );
      return;
    }
    if (request.url === "/reset" && request.method === "POST") {
      calls.length = 0;
      // A fresh default script too: it remembers one-shot failures per instance,
      // so a reused server must not carry them into the next test.
      reply = defaultMockReply(latency);
      response.writeHead(204).end();
      return;
    }
    if (request.method === "GET" && request.url) {
      const file = {
        "/asset.png": { bytes: PNG_BYTES, type: "image/png" },
        "/doc.pdf": { bytes: PDF_BYTES, type: "application/pdf" },
        "/fake.png": { bytes: HTML, type: "text/html; charset=utf-8" },
        "/page": { bytes: HTML, type: "text/html; charset=utf-8" },
      }[request.url];
      if (file) {
        assetHits.push(request.url);
        response.writeHead(200, {
          "content-type": file.type,
          "content-length": String(file.bytes.length),
        });
        response.end(file.bytes);
        return;
      }
    }
    const body = JSON.parse(await readBody(request)) as {
      messages: MockMessage[];
      session_id?: string;
      tools?: MockCall["tools"];
      max_results?: number;
      response_format?: Record<string, unknown>;
    };
    const call: MockCall = {
      messages: body.messages,
      bodySession: body.session_id,
      session: request.headers["x-session-id"] as string | undefined,
      authorization: request.headers.authorization,
      title: request.headers["x-title"] as string | undefined,
      referer: request.headers["http-referer"] as string | undefined,
      userAgent: request.headers["user-agent"] as string | undefined,
      tools: body.tools,
      maxResults: body.max_results,
      responseFormat: body.response_format,
    };
    calls.push(call);

    const result = reply(call);
    if (result.delay) await new Promise((done) => setTimeout(done, result.delay));
    if (response.destroyed || response.writableEnded) return;
    // Search answers with rendered content; only chat calls use the choices envelope.
    const search = body.max_results !== undefined;
    response.writeHead(result.status ?? 200, {
      "content-type": search ? "text/markdown; charset=utf-8" : "application/json",
    });
    response.end(
      result.status && result.status >= 400
        ? result.raw ?? ""
        : search
          ? result.content ?? ""
          : JSON.stringify({
              choices: [
                {
                  message: result.message ?? {
                    content: result.content ?? "",
                    ...(result.toolCalls
                      ? { tool_calls: result.toolCalls.map((call) => ({ type: "function", ...call })) }
                      : {}),
                  },
                  finish_reason: result.finishReason ?? "stop",
                },
              ],
              // OpenAI-compatible usage, unless a spec asks for a provider without it.
              ...(call.messages.some((message) =>
                contentText(message.content).includes("zznotokens"),
              )
                ? {}
                : {
                    usage: {
                      prompt_tokens: 1200,
                      completion_tokens: 300,
                      total_tokens: 1500,
                      prompt_tokens_details: { cached_tokens: 1000, cache_write_tokens: 0 },
                    },
                  }),
            }),
    );
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${port}/v1`,
    calls,
    assetHits,
    reset: () => {
      calls.length = 0;
      assetHits.length = 0;
    },
    setReply: (next) => {
      reply = next ?? defaultMockReply(latency);
    },
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
