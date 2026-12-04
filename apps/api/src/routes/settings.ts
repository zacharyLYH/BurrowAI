import { Hono } from "hono";
import type { ProviderSummary } from "@burrowai/types";
import type { AuthContext, AuthEnv } from "../auth.ts";
import {
  readProviderConfigs,
  readSettings,
  writeModelConfig,
  writeSearchConfig,
  writeSettings,
} from "../db.ts";
import { chatCompletion, type ProviderConfig } from "../llm.ts";
import { searchWeb } from "../search.ts";
import { parseProvider, parseSettingsPatch } from "../validation.ts";

export const settingsRoutes = new Hono<AuthEnv>();

const providerSummary = (config: ProviderConfig | null): ProviderSummary => ({
  configured: Boolean(config),
  baseUrl: config?.baseUrl ?? "",
  model: config?.model ?? "",
});

// A small request proves the endpoint and key; the answer shape does not matter.
const verifyProvider = async (kind: "model" | "search", config: ProviderConfig) => {
  if (kind === "search") {
    const raw = await searchWeb(config, "verification", undefined, 30_000);
    if (!raw.trim()) throw new Error("Empty response from the provider");
    return;
  }
  const reply = await chatCompletion(
    config,
    [{ role: "user", content: "Reply with the single word: ready" }],
    { timeoutMs: 30_000 },
  );
  if (!reply.content.trim()) throw new Error("Empty response from the provider");
};

const saveProvider = (kind: "model" | "search") => async (c: AuthContext) => {
  const userId = c.get("userId");
  const stored = readProviderConfigs(userId)[kind];
  const parsed = parseProvider(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  // A blank key keeps the stored one, so editing a URL need not resend secrets.
  const apiKey = parsed.body.apiKey || stored?.apiKey || "";
  if (!apiKey) return c.json({ error: "baseUrl, model and apiKey are required" }, 400);
  const config: ProviderConfig = { ...parsed.body, apiKey };

  try {
    await verifyProvider(kind, config);
  } catch (error) {
    return c.json(
      { error: error instanceof Error ? error.message : "Could not verify the endpoint" },
      400,
    );
  }

  (kind === "model" ? writeModelConfig : writeSearchConfig)(userId, config);
  return c.json({ provider: providerSummary(config) });
};

settingsRoutes.get("/", (c) => {
  const userId = c.get("userId");
  const providers = readProviderConfigs(userId);
  return c.json({
    settings: readSettings(userId),
    model: providerSummary(providers.model),
    search: providerSummary(providers.search),
  });
});

settingsRoutes.post("/model", saveProvider("model"));
settingsRoutes.post("/search", saveProvider("search"));

settingsRoutes.patch("/", async (c) => {
  const parsed = parseSettingsPatch(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  return c.json({ settings: writeSettings(c.get("userId"), parsed.body) });
});
