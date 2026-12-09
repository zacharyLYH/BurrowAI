import { Hono } from "hono";
import type { ProviderSummary } from "@burrowai/types";
import type { AuthContext, AuthEnv } from "../auth.ts";
import {
  readProviderConfigs,
  readSettings,
  readTtsConfig,
  writeModelConfig,
  writeSearchConfig,
  writeSettings,
  writeTtsConfig,
} from "../db.ts";
import { verifySpeech } from "../audio.ts";
import { chatCompletion, type ProviderConfig } from "../llm.ts";
import { searchWeb } from "../search.ts";
import { parseProvider, parseSettingsPatch } from "../validation.ts";

export const settingsRoutes = new Hono<AuthEnv>();

type ProviderKind = "model" | "search" | "tts";

const readProvider = (userId: string, kind: ProviderKind): ProviderConfig | null =>
  kind === "tts" ? readTtsConfig(userId) : readProviderConfigs(userId)[kind];

const writeProvider = (userId: string, kind: ProviderKind, config: ProviderConfig) =>
  (kind === "model"
    ? writeModelConfig
    : kind === "search"
      ? writeSearchConfig
      : writeTtsConfig)(userId, config);

const summarizeProvider = (providerConfig: ProviderConfig | null): ProviderSummary => ({
  configured: Boolean(providerConfig),
  baseUrl: providerConfig?.baseUrl ?? "",
  model: providerConfig?.model ?? "",
});

// A small request proves the endpoint and key; the answer shape does not matter.
const verifyProviderReachable = async (
  providerKind: ProviderKind,
  providerConfig: ProviderConfig,
) => {
  if (providerKind === "tts") {
    await verifySpeech(providerConfig);
    return;
  }
  if (providerKind === "search") {
    const searchResponse = await searchWeb(
      providerConfig,
      "verification",
      undefined,
      30_000,
    );
    if (!searchResponse.trim()) throw new Error("Empty response from the provider");
    return;
  }
  const verificationReply = await chatCompletion(
    providerConfig,
    [{ role: "user", content: "Reply with the single word: ready" }],
    { timeoutMs: 30_000 },
  );
  if (!verificationReply.content.trim()) throw new Error("Empty response from the provider");
};

const saveProviderRoute = (providerKind: ProviderKind) => async (c: AuthContext) => {
  const userId = c.get("userId");
  const storedConfig = readProvider(userId, providerKind);
  const parsedProvider = parseProvider(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsedProvider) return c.json({ error: parsedProvider.error }, 400);
  // A blank key keeps the stored one, so editing a URL need not resend secrets.
  const apiKey = parsedProvider.body.apiKey || storedConfig?.apiKey || "";
  if (!apiKey) return c.json({ error: "baseUrl, model and apiKey are required" }, 400);
  const providerConfig: ProviderConfig = { ...parsedProvider.body, apiKey };

  try {
    await verifyProviderReachable(providerKind, providerConfig);
  } catch (verificationError) {
    return c.json(
      {
        error:
          verificationError instanceof Error
            ? verificationError.message
            : "Could not verify the endpoint",
      },
      400,
    );
  }

  writeProvider(userId, providerKind, providerConfig);
  return c.json({ provider: summarizeProvider(providerConfig) });
};

settingsRoutes.get("/", (c) => {
  const userId = c.get("userId");
  const providerConfigs = readProviderConfigs(userId);
  return c.json({
    settings: readSettings(userId),
    model: summarizeProvider(providerConfigs.model),
    search: summarizeProvider(providerConfigs.search),
    tts: summarizeProvider(readTtsConfig(userId)),
  });
});

settingsRoutes.post("/model", saveProviderRoute("model"));
settingsRoutes.post("/search", saveProviderRoute("search"));
settingsRoutes.post("/tts", saveProviderRoute("tts"));

settingsRoutes.patch("/", async (c) => {
  const parsedSettings = parseSettingsPatch(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsedSettings) return c.json({ error: parsedSettings.error }, 400);
  return c.json({ settings: writeSettings(c.get("userId"), parsedSettings.body) });
});
