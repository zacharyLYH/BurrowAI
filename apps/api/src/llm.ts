import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { CircuitOpenError } from "./circuit-breaker.ts";
import { fillPrompt, STRUCTURED_CORRECTION_PROMPT } from "./prompts.ts";
import { trace } from "./trace.ts";

export type ProviderConfig = { baseUrl: string; model: string; apiKey: string };

// Anthropic caches only at explicit breakpoints. OpenRouter exposes a top-level
// automatic breakpoint for Claude, so request it there; implicit-caching
// providers need no field, and arbitrary OpenAI-compatible endpoints may reject
// an unknown one.
export const providerCacheControl = (config: ProviderConfig) => {
  try {
    const host = new URL(config.baseUrl).hostname;
    const openRouter = host === "openrouter.ai" || host.endsWith(".openrouter.ai");
    return openRouter && config.model.includes("anthropic/")
      ? { type: "ephemeral" as const }
      : undefined;
  } catch {
    return undefined;
  }
};
export type ToolSpec = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "auto" | "low" | "high" } };
type ChatContent = string | ChatContentPart[];
export type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: ChatContent;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
};

// Providers sometimes wrap JSON in prose or a fence even when asked for a
// schema. One tolerant parser keeps every structured reply on the same rule.
export function parseJsonReply<T = unknown>(replyContent: string): T | null {
  const trimmedReply = replyContent.trim();
  const fencedReply = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(trimmedReply)?.[1] ?? trimmedReply;
  try {
    return JSON.parse(fencedReply) as T;
  } catch {
    const start = fencedReply.indexOf("{");
    const end = fencedReply.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(fencedReply.slice(start, end + 1)) as T;
    } catch {
      return null;
    }
  }
}

export type Checked<T> = { value: T; errors?: undefined } | { value?: undefined; errors: string[] };

// One response-format wrapper for every structured contract: the provider is
// asked for a named, strict schema.
export const jsonSchemaFormat = (name: string, schema: Record<string, unknown>) => ({
  type: "json_schema" as const,
  json_schema: { name, strict: true, schema },
});

// A provider can ignore a schema. One correction call, driven by the checker's
// exact errors, is shared by every structured contract.
export async function askStructured<T>(options: {
  label: string;
  messages: ChatMessage[];
  request: (messages: ChatMessage[]) => Promise<string>;
  check: (replyContent: string) => Checked<T>;
  onInvalid?: (errors: string[]) => void;
}): Promise<T> {
  const attempt = async (conversation: ChatMessage[]) => {
    const content = await options.request(conversation);
    return { content, checked: options.check(content) };
  };

  const firstAttempt = await attempt(options.messages);
  if (firstAttempt.checked.errors === undefined) return firstAttempt.checked.value;
  options.onInvalid?.(firstAttempt.checked.errors);

  const correctedAttempt = await attempt([
    ...options.messages,
    { role: "assistant", content: firstAttempt.content },
    {
      role: "user",
      content: fillPrompt(STRUCTURED_CORRECTION_PROMPT, {
        errors: firstAttempt.checked.errors.join("; "),
      }),
    },
  ]);
  if (correctedAttempt.checked.errors !== undefined) {
    throw new Error(
      `${options.label} returned invalid JSON: ${correctedAttempt.checked.errors.slice(0, 3).join("; ")}`,
    );
  }
  return correctedAttempt.checked.value;
}

// Request bodies cross a trust boundary, so accept unknown content and read only
// text parts. Typed messages get the same path as parsed provider payloads.
export const contentText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part) => {
      const text = part && typeof part === "object" ? (part as { text?: unknown }).text : null;
      return typeof text === "string" ? [text] : [];
    })
    .join("\n");
};
// The usage fields lineage size and cache diagnostics need; omitted providers
// leave them absent.
type TokenUsage = {
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number;
  cacheWriteTokens?: number;
};
export type EmptyReplyDiagnostics = {
  contentType: "string" | "array" | "null" | "undefined" | "other";
  textChars: number;
  contentParts?: number;
  partTypes?: string[];
  contentKeys?: string[];
  messageKeys: string[];
  toolCalls: number;
  reasoningChars: number;
  refusalChars?: number;
  prompt?: number;
  completion?: number;
  rawChars: number;
};
const contentTypeOf = (content: unknown): EmptyReplyDiagnostics["contentType"] =>
  typeof content === "string"
    ? "string"
    : Array.isArray(content)
      ? "array"
      : content === null
        ? "null"
        : content === undefined
          ? "undefined"
          : "other";
const partTypesOf = (content: unknown[]) =>
  content.flatMap((part) => {
    const type = part && typeof part === "object" ? (part as { type?: unknown }).type : undefined;
    return typeof type === "string" ? [type] : [];
  });
const contentKeysOf = (content: unknown) =>
  content && typeof content === "object" && !Array.isArray(content)
    ? Object.keys(content as Record<string, unknown>)
    : undefined;
// Say what actually arrived, so an "empty" reply is diagnosable from the card
// and the log instead of looking like a provider outage.
const emptyReplyMessage = (diagnostics: EmptyReplyDiagnostics) => {
  if (diagnostics.reasoningChars > 0 && diagnostics.textChars === 0)
    return "The model returned reasoning but no text";
  if (diagnostics.refusalChars) return "Provider refused to answer";
  return "Model returned an empty reply";
};
export type ChatReply = {
  content: string;
  toolCalls: ToolCall[];
  usage?: TokenUsage;
  finishReason?: string;
  reasoning: string;
};
export type ChatPurpose = "answer" | "review" | "gap";
type ChatOptions = {
  sessionId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  timeoutMessage?: string;
  retry?: boolean;
  tools?: ToolSpec[];
  purpose?: ChatPurpose;
  // Structured-output requests carry the same JSON schema the API validates.
  responseFormat?: Record<string, unknown>;
};

// The agent's only view of a model; the HTTP adapter below satisfies it.
export type Model = (
  messages: ChatMessage[],
  options?: Pick<ChatOptions, "sessionId" | "signal" | "tools" | "purpose" | "responseFormat">,
) => Promise<ChatReply>;

const MODEL_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS ?? 300_000);
// A long answer can legitimately need a lot of tokens; a silent provider cap
// turns into a truncated reply, so ask for the full budget explicitly.
const MODEL_MAX_TOKENS = Number(process.env.LLM_MAX_TOKENS ?? 200_000);
// Temporary debug capture: full model conversation and reasoning, with image
// bytes elided. Set TRACE_CONVERSATIONS=0 to disable.
const TRACE_CONVERSATIONS = process.env.TRACE_CONVERSATIONS !== "0";
const PROVIDER_APP_NAME = "BurrowAI";
// The canonical origin from the comma-separated allow-list; used for attribution.
const attributionOrigin = () => (process.env.APP_ORIGIN ?? "").split(",")[0].trim();
const RETRYABLE_STATUSES = new Set([408, 409, 429, 500, 502, 503, 504]);
const PRIVATE_ADDRESS_PATTERN = /^(0\.|10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::1$|f[cd]|fe80)/i;

// Image bytes are not useful in a trace; every text part stays intact.
const traceConversation = (messages: ChatMessage[]) =>
  JSON.stringify(messages, (_key, value) => {
    if (typeof value !== "string" || !value.startsWith("data:image/")) return value;
    const commaAt = value.indexOf(",");
    return commaAt === -1 ? value : `${value.slice(0, commaAt + 1)}<omitted>`;
  });

const isAbortError = (error: unknown) =>
  error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");

export class ProviderHttpError extends Error {
  readonly status: number;
  constructor(status: number, body: string) {
    // An HTML error page is noise in a card; the status is the signal.
    const rendered = /^\s*<(!doctype|html)/i.test(body);
    super(rendered ? `HTTP ${status}` : body.trim().slice(0, 500) || `HTTP ${status}`);
    this.name = "ProviderHttpError";
    this.status = status;
  }
}

export class ProviderTimeoutError extends Error {
  constructor(message = "Model timed out") {
    super(message);
    this.name = "ProviderTimeoutError";
  }
}

export class EmptyReplyError extends Error {
  readonly finishReason: string | undefined;
  readonly diagnostics: EmptyReplyDiagnostics;
  constructor(finishReason: string | undefined, diagnostics: EmptyReplyDiagnostics) {
    super(emptyReplyMessage(diagnostics));
    this.name = "EmptyReplyError";
    this.finishReason = finishReason;
    this.diagnostics = diagnostics;
  }
}

// A truncated reply is a budget failure, not a malformed one. Naming it keeps
// the card's reason honest and lets a retry make sense.
export class TruncatedReplyError extends Error {
  readonly finishReason: string;
  readonly retryable = true;
  constructor() {
    super("Model reply was truncated");
    this.name = "TruncatedReplyError";
    this.finishReason = "length";
  }
}

// A bad request or a missing page is the caller's fault, not an outage; those
// must not trip the research circuit breaker. An already-open circuit is an
// outage signal by definition.
const NON_FAILURE_STATUSES = new Set([400, 404, 422]);
export const isProviderFailure = (error: unknown) =>
  error instanceof CircuitOpenError ||
  !(error instanceof Error && error.name === "AbortError") &&
  !(error instanceof ProviderHttpError && NON_FAILURE_STATUSES.has(error.status));

// User-supplied endpoints must not reach this machine or a private network.
export async function safeEndpoint(raw: string) {
  const url = new URL(raw);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("The endpoint must use http or https.");
  // The loopback escape hatch is for local development and tests only.
  if (process.env.ALLOW_PRIVATE_PROVIDERS === "1") return url;
  if (url.protocol !== "https:") throw new Error("The endpoint must use https.");
  const hosts = isIP(url.hostname)
    ? [url.hostname]
    : (await lookup(url.hostname, { all: true })).map((item) => item.address);
  if (hosts.length === 0 || hosts.some((host) => PRIVATE_ADDRESS_PATTERN.test(host))) {
    throw new Error("That endpoint points to a private address.");
  }
  return url;
}

type ProviderMessage = {
  content?: unknown;
  tool_calls?: unknown;
  reasoning?: unknown;
  reasoning_content?: unknown;
  refusal?: unknown;
};

const tokenCount = (value: unknown) => (typeof value === "number" ? value : undefined);

const parseChatReply = (raw: string) => {
  try {
    const parsed = JSON.parse(raw) as {
      choices?: {
        message?: ProviderMessage;
        finish_reason?: unknown;
      }[];
      usage?: {
        prompt_tokens?: unknown;
        completion_tokens?: unknown;
        prompt_tokens_details?: {
          cached_tokens?: unknown;
          cache_write_tokens?: unknown;
        };
        prompt_cache_hit_tokens?: unknown;
      };
    };
    const choice = parsed.choices?.[0];
    const message = choice?.message;
    if (!message) throw new Error("no message");
    const usage = parsed.usage;
    const cachedTokens =
      tokenCount(usage?.prompt_tokens_details?.cached_tokens) ??
      tokenCount(usage?.prompt_cache_hit_tokens);
    const cacheWriteTokens = tokenCount(usage?.prompt_tokens_details?.cache_write_tokens);
    const measured =
      typeof usage?.prompt_tokens === "number" && typeof usage.completion_tokens === "number"
        ? {
            promptTokens: usage.prompt_tokens,
            completionTokens: usage.completion_tokens,
            ...(cachedTokens !== undefined ? { cachedTokens } : {}),
            ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
          }
        : undefined;
    const finishReason =
      typeof choice?.finish_reason === "string" ? choice.finish_reason : undefined;
    return { message, usage: measured, finishReason, rawChars: raw.length };
  } catch {
    throw new Error(`The provider sent an unexpected response: ${raw.trim().slice(0, 300)}`);
  }
};

const toolCallsOf = (value: unknown): ToolCall[] =>
  Array.isArray(value)
    ? value.flatMap((raw) => {
        const call = raw as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
        if (
          typeof call?.id !== "string" ||
          typeof call.function?.name !== "string" ||
          typeof call.function.arguments !== "string"
        ) {
          return [];
        }
        return [
          {
            id: call.id,
            // Providers require the echoed call to keep its type.
            type: "function" as const,
            function: { name: call.function.name, arguments: call.function.arguments },
          },
        ];
      })
    : [];

const reasoningTextOf = (message: ProviderMessage) =>
  [message.reasoning, message.reasoning_content]
    .map((value) => contentText(value))
    .filter(Boolean)
    .join("\n");

const emptyReplyDiagnostics = (
  message: ProviderMessage,
  usage: TokenUsage | undefined,
  rawChars: number,
): EmptyReplyDiagnostics => {
  const content = message.content;
  const text = contentText(content);
  const reasoning = reasoningTextOf(message);
  const refusal = contentText(message.refusal);
  const contentKeys = contentKeysOf(content);
  return {
    contentType: contentTypeOf(content),
    textChars: text.length,
    ...(Array.isArray(content)
      ? { contentParts: content.length, partTypes: partTypesOf(content) }
      : {}),
    ...(contentKeys ? { contentKeys } : {}),
    messageKeys: Object.keys(message),
    toolCalls: toolCallsOf(message.tool_calls).length,
    reasoningChars: reasoning.length,
    ...(refusal ? { refusalChars: refusal.length } : {}),
    ...(usage ? { prompt: usage.promptTokens, completion: usage.completionTokens } : {}),
    rawChars,
  };
};

// One traced HTTP attempt. The loop owns retry policy; this function owns the
// request shape and the error it throws for a non-2xx reply.
const sendProviderRequest = (options: {
  target: URL;
  config: ProviderConfig;
  requestBody: string;
  referer: string;
  signal: AbortSignal;
  attempt: number;
  sessionId?: string;
}) =>
  trace
    .traced(
      "model.attempt",
      { attempt: options.attempt + 1 },
      async () => {
        const response = await fetch(options.target, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${options.config.apiKey}`,
            "user-agent": PROVIDER_APP_NAME,
            "x-title": PROVIDER_APP_NAME,
            ...(options.referer ? { "http-referer": options.referer } : {}),
            ...(options.sessionId ? { "x-session-id": options.sessionId } : {}),
          },
          body: options.requestBody,
          signal: options.signal,
          redirect: "error",
        });
        const responseText = await response.text();
        if (!response.ok) throw new ProviderHttpError(response.status, responseText);
        return { responseText, status: response.status };
      },
      ({ responseText, status }) => ({ httpStatus: status, chars: responseText.length }),
    )
    .then((result) => result.responseText);

// One POST path for chat and search: the caller owns the payload and shapes the
// response; search passes its body through untouched.
export async function postToProvider(
  config: ProviderConfig,
  payload: Record<string, unknown>,
  options: Pick<
    ChatOptions,
    "sessionId" | "signal" | "timeoutMs" | "timeoutMessage" | "retry"
  > = {},
) {
  const base = await safeEndpoint(config.baseUrl);
  const target = new URL(`${base.href.replace(/\/+$/, "")}/chat/completions`);
  const timeout = options.timeoutMs ?? MODEL_TIMEOUT_MS;
  const referer = attributionOrigin();
  const requestBody = JSON.stringify(payload);

  // One retry for transient failures; bad credentials and bad requests surface.
  for (let attempt = 0; ; attempt++) {
    const canRetry = attempt === 0 && options.retry !== false && !options.signal?.aborted;
    // Fresh per attempt: one timed-out try must not poison its retry.
    const signal = options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(timeout)])
      : AbortSignal.timeout(timeout);

    try {
      return await sendProviderRequest({
        target,
        config,
        requestBody,
        referer,
        signal,
        attempt,
        sessionId: options.sessionId,
      });
    } catch (error) {
      // A caller cancellation is not evidence that the provider is unhealthy.
      // Preserve AbortError so the circuit breaker can ignore it.
      if (options.signal?.aborted) {
        throw new DOMException("The operation was aborted", "AbortError");
      }
      const status = error instanceof ProviderHttpError ? error.status : undefined;
      if (canRetry && (status ? RETRYABLE_STATUSES.has(status) : !isAbortError(error))) {
        trace.event("model.retry", {
          attempt: attempt + 1,
          reason: status ? `HTTP ${status}` : error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      throw isAbortError(error) ? new ProviderTimeoutError(options.timeoutMessage) : error;
    }
  }
}

export async function chatCompletion(
  config: ProviderConfig,
  messages: ChatMessage[],
  options: ChatOptions = {},
) {
  if (TRACE_CONVERSATIONS) {
    trace.event("model.request", {
      purpose: options.purpose ?? "answer",
      messages: traceConversation(messages),
    });
  }
  const cacheControl = providerCacheControl(config);
  const raw = await postToProvider(
    config,
    {
      model: config.model,
      messages,
      max_tokens: MODEL_MAX_TOKENS,
      ...(options.sessionId ? { session_id: options.sessionId } : {}),
      ...(options.tools?.length ? { tools: options.tools } : {}),
      ...(options.responseFormat ? { response_format: options.responseFormat } : {}),
      ...(cacheControl ? { cache_control: cacheControl } : {}),
    },
    options,
  );
  const { message, usage, finishReason, rawChars } = parseChatReply(raw);
  const content = contentText(message.content);
  const toolCalls = toolCallsOf(message.tool_calls);
  const reasoning = reasoningTextOf(message);
  if (TRACE_CONVERSATIONS) {
    trace.event("model.response", {
      purpose: options.purpose ?? "answer",
      reply: JSON.stringify({ content, toolCalls }),
      reasoning,
    });
  }
  if (finishReason === "length") throw new TruncatedReplyError();
  if (!content.trim() && toolCalls.length === 0) {
    throw new EmptyReplyError(finishReason, emptyReplyDiagnostics(message, usage, rawChars));
  }
  return {
    content,
    toolCalls,
    reasoning,
    ...(usage ? { usage } : {}),
    ...(finishReason ? { finishReason } : {}),
  } satisfies ChatReply;
}
