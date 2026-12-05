import type { Source } from "@burrowai/types";
import { postToProvider, type ProviderConfig, type ToolSpec } from "./llm.ts";

// Search is one tool call inside the run budget; cap it so a wedged provider
// cannot eat the whole run.
const BUDGET_MS = Number(process.env.SEARCH_TIMEOUT_MS ?? 60_000);
const MAX_RESULTS = 5;
const MAX_PAGES = 3;
const URL_PATTERN = /https:\/\/[^\s<>"'`]+/g;

// Host-agnostic shapes that are almost never the article the model wants.
const INDEX_PATH =
  /^\/(search(\/|$)|results(\/|$)|feed(\/|$)|explore(\/|$)|trending(\/|$)|home(\/|$))/i;
const SEARCH_PARAM = /^(q|query|search|search_query|s)$/i;

// A URL tool call should point at a page, not a site index or a search page.
// This only filters what the model asks us to read; the provider still decides
// what its own search fetches.
export function unreadableUrlReason(raw: string): string | null {
  const url = new URL(raw);
  if (!["http:", "https:"].includes(url.protocol)) return "not an http(s) URL";
  if (url.username || url.password) return "a URL with credentials";
  if (INDEX_PATH.test(url.pathname)) return "a site index page";
  if ([...url.searchParams.keys()].some((key) => SEARCH_PARAM.test(key))) {
    return "a search results page";
  }
  return null;
}

// One dispatching tool: search, read a page, or download a verified image/PDF.
export const SEARCH_TOOL: ToolSpec = {
  type: "function",
  function: {
    name: "web_search",
    description:
      "Search the web, read a page, or download an image/PDF. Use when agent needs up to date and changing information or needs to browse a URL. Call with one focused query or one absolute URL. Prefer a specific article or video URL; do not pass home, search, channel, or feed pages.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "One search query, or one absolute URL." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
};

// The search endpoint speaks the chat-completions request shape but answers
// with rendered Markdown. Keep that body opaque.
export const searchWeb = (
  config: ProviderConfig,
  query: string,
  signal?: AbortSignal,
  timeoutMs = BUDGET_MS,
) =>
  postToProvider(
    config,
    {
      model: config.model,
      messages: [{ role: "user", content: query }],
      max_results: MAX_RESULTS,
      max_pages: MAX_PAGES,
    },
    { signal, timeoutMs, retry: false, timeoutMessage: "Search timed out" },
  );

const trimUrl = (url: string) => {
  let next = url.replace(/[.,;:!?]+$/, "");
  // Markdown wrappers add a closing delimiter; keep balanced URL parentheses.
  while (/[)\]]$/.test(next)) {
    const balance = (next.match(/[([]/g) ?? []).length - (next.match(/[)\]]/g) ?? []).length;
    if (balance >= 0) break;
    next = next.slice(0, -1);
  }
  return next;
};

// A provider may answer in the OpenAI chat envelope. Read its content when it
// does, so the model gets Markdown either way; a bare body is already the text.
export function searchText(raw: string): string {
  try {
    const searchPayload = JSON.parse(raw) as { choices?: { message?: { content?: unknown } }[] };
    const content = searchPayload.choices?.[0]?.message?.content;
    if (typeof content === "string") return content;
  } catch {
    // Not JSON: the body is the page text.
  }
  return raw;
}

// Diagnostic only: how link-heavy a scraped body is (see check-search). Cards do
// not source these; a source is only a page the agent asked to read by URL.
export function sourcesFromMarkdown(markdown: string): Source[] {
  const urls = (markdown.match(URL_PATTERN) ?? [])
    .map(trimUrl)
    .filter((url) => URL.canParse(url));
  return [...new Set(urls)].map((url) => ({ title: url, url }));
}
