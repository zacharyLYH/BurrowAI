// One random Wikipedia topic, steered toward pages a person can actually read.
// The Action API returns ten candidates in one request; the scoring below picks
// the least stub-like one. All of this is client-side and disposable.

type WikipediaPage = {
  title?: string;
  description?: string;
  extract?: string;
  fullurl?: string;
  pageviews?: Record<string, number | null>;
};

type WikipediaResponse = { query?: { pages?: WikipediaPage[] } };

const ENDPOINT =
  "https://en.wikipedia.org/w/api.php" +
  "?action=query&generator=random&grnnamespace=0&grnlimit=10" +
  "&prop=extracts|description|pageviews|info&inprop=url" +
  "&exintro=1&explaintext=1&exlimit=10&format=json&formatversion=2&origin=*";
const TIMEOUT_MS = 5000;
const MAX_ATTEMPTS = 2;

const LIST_START = /^(List|Index|Outline|Timeline|Glossary) of /i;
const BARE_YEAR = /^\d{3,4}$/;
const NGC = /^NGC \d+/i;
const STUB =
  /\b(is|was) (a|an) (species|genus|village|river|canal|municipality|railway station)\b/i;
const TAXONOMY =
  /\b(species|genus|subspecies|moth|beetle|asteroid|galaxy|river|canal|village|municipality|railway station|album|single|song)\b/i;
const ROLE =
  /\b(scientist|writer|artist|musician|politician|philosopher|inventor|mathematician|film|novel|theory|war|battle|company|architect|composer)\b/i;

export class SurpriseMeError extends Error {
  readonly kind: "busy" | "failed";
  readonly retryAfterMs: number;

  constructor(kind: "busy" | "failed", message: string, retryAfterMs = 0) {
    super(message);
    this.name = "SurpriseMeError";
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
  }
}

const clean = (value: string) => value.replace(/\s+/g, " ").trim();

const truncate = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;

const pageViews = (page: WikipediaPage) =>
  Object.values(page.pageviews ?? {}).reduce<number>(
    (total, views) => total + (views ?? 0),
    0,
  );

const acceptable = (page: WikipediaPage) => {
  const title = clean(page.title ?? "");
  const description = clean(page.description ?? "");
  const extract = clean(page.extract ?? "");
  return (
    title.length > 0 &&
    extract.length >= 200 &&
    !LIST_START.test(title) &&
    !LIST_START.test(description) &&
    !BARE_YEAR.test(title) &&
    !NGC.test(title) &&
    !STUB.test(extract)
  );
};

const score = (page: WikipediaPage) => {
  const description = clean(page.description ?? "");
  const extract = clean(page.extract ?? "");
  return (
    (description ? 2 : 0) +
    Math.min(4, extract.length / 200) +
    Math.min(6, Math.log10(pageViews(page) + 1) * 1.5) +
    (ROLE.test(description) ? 1 : 0) -
    (TAXONOMY.test(`${page.title ?? ""} ${description}`) ? 2 : 0)
  );
};

const pick = (pages: WikipediaPage[]) =>
  pages
    .filter(acceptable)
    .map((page) => ({ page, score: score(page) + Math.random() / 100 }))
    .sort((left, right) => right.score - left.score)[0]?.page ?? null;

const formatQuestion = (page: WikipediaPage) => {
  const title = truncate(clean(page.title ?? ""), 120);
  const description = truncate(clean(page.description ?? "").replace(/\.$/, ""), 160);
  const extract = truncate(
    clean(page.extract ?? "").split(/(?<=[.!?])\s+/).slice(0, 2).join(" "),
    500,
  );
  const url =
    page.fullurl ??
    `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;
  return [
    `Wikipedia: "${title}"${description ? ` — ${description}.` : "."}`,
    extract,
    `What's the story here? (Source: ${url})`,
  ]
    .filter(Boolean)
    .join(" ");
};

const request = async (signal: AbortSignal): Promise<WikipediaResponse> => {
  const response = await fetch(ENDPOINT, {
    headers: { "Api-User-Agent": `BurrowAI/1.0 (${location.origin})` },
    signal,
  });
  if (response.status === 429) {
    const seconds = Number(response.headers.get("Retry-After"));
    const retryAfterMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 5000;
    throw new SurpriseMeError(
      "busy",
      "Wikipedia is busy. Try again in a moment.",
      retryAfterMs,
    );
  }
  if (!response.ok) throw new Error(`Wikipedia answered ${response.status}`);
  return (await response.json()) as WikipediaResponse;
};

export async function fetchSurpriseMe(signal: AbortSignal): Promise<string> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      const page = pick((await request(requestSignal)).query?.pages ?? []);
      if (page) return formatQuestion(page);
    } catch (cause) {
      // A user cancel is not a failure and is never retried.
      if (signal.aborted) throw cause;
      // A busy server should surface immediately; retrying makes it worse.
      if (cause instanceof SurpriseMeError && cause.kind === "busy") throw cause;
      lastError = cause;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new SurpriseMeError("failed", "Couldn't find a topic. Try again.");
}
