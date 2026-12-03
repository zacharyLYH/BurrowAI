// Dev-only: print one user's stored provider row, then prove search answers.
// Run through `make check-search EMAIL=... [URL=...]`; secrets never print.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { readProviderConfigs } from "../src/db.ts";
import { safeEndpoint } from "../src/llm.ts";
import { searchWeb, searchText, sourcesFromMarkdown } from "../src/search.ts";

const dataDir = process.env.DATA_DIR ?? fileURLToPath(new URL("../data/", import.meta.url));
const email = process.argv[2] ?? process.env.LOCAL_TEST_EMAIL ?? "demo@burrowai.dev";
const probe = process.argv[3] ?? "how do heat pumps work";

const db = new DatabaseSync(join(dataDir, "burrowai.db"));
const row = db
  .prepare(
    `SELECT id, model_base_url, model_name, length(model_api_key_enc) AS model_key,
            search_base_url, search_model, length(search_api_key_enc) AS search_key
     FROM users WHERE email = ?`,
  )
  .get(email) as Record<string, string | number | null> | undefined;
db.close();
if (!row) throw new Error(`No user with email ${email}`);
console.log("row:", JSON.stringify(row));

const { search } = readProviderConfigs(String(row.id));
if (!search) {
  console.log('search: NOT CONFIGURED — every web_search call answers "No search provider is configured."');
  process.exit(1);
}
console.log("search:", `${search.baseUrl} | ${search.model} | key ${search.apiKey.length} chars`);
console.log("guard:", (await safeEndpoint(search.baseUrl)).href);

const health = await fetch(new URL("/health", search.baseUrl), {
  signal: AbortSignal.timeout(10_000),
});
console.log("health:", health.status, (await health.text()).trim().slice(0, 80));

const raw = await searchWeb(search, probe, undefined, 120_000);
// Unwrapped, so the report is about what the model would read.
const text = searchText(raw);
const shape = raw.trim().startsWith("{") ? "json body" : "markdown body";
console.log("probe:", `${shape} | ${text.length} text chars | ${sourcesFromMarkdown(text).length} urls`);
