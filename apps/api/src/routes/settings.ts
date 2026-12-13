import { Hono } from "hono";
import type { ProviderKind, ProviderSummary } from "@burrowai/types";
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
import {
  chatCompletion,
  jsonSchemaFormat,
  parseJsonReply,
  type ProviderConfig,
} from "../llm.ts";
import { searchWeb } from "../search.ts";
import { PROVIDER_CHECK_PROMPT } from "../prompts.ts";
import { parseProvider, parseSettingsPatch } from "../validation.ts";

export const settingsRoutes = new Hono<AuthEnv>();

const summarizeProvider = (providerConfig: ProviderConfig | null): ProviderSummary => ({
  configured: Boolean(providerConfig),
  baseUrl: providerConfig?.baseUrl ?? "",
  model: providerConfig?.model ?? "",
});

// Model providers must support structured output. Verification asks for a
// small JSON object, so an endpoint that only returns free text is refused at
// save time instead of failing cards later.
const PROVIDER_VERIFY_FORMAT = jsonSchemaFormat("provider_check", {
  type: "object",
  additionalProperties: false,
  required: ["ready"],
  properties: {
    ready: {
      type: "string",
      description:
        "Return the literal string 'ready' when the provider can follow a JSON schema. Any other value is a failure.",
    },
  },
});

const verifyModelProvider = async (nextProviderConfig: ProviderConfig) => {
  // chatCompletion already fails an empty reply, so this only has to judge shape.
  const verificationReply = await chatCompletion(
    nextProviderConfig,
    [{ role: "user", content: PROVIDER_CHECK_PROMPT }],
    { timeoutMs: 30_000, responseFormat: PROVIDER_VERIFY_FORMAT },
  );
  const readinessValue = parseJsonReply<{ ready?: unknown }>(verificationReply.content)?.ready;
  if (readinessValue !== "ready") throw new Error("Provider did not return structured output");
};

const verifySearchProvider = async (nextProviderConfig: ProviderConfig) => {
  const searchProbeReply = await searchWeb(nextProviderConfig, "verification", undefined, 30_000);
  if (!searchProbeReply.trim()) throw new Error("Empty response from the provider");
};

type ProviderHandlers = {
  read: (userId: string) => ProviderConfig | null;
  write: (userId: string, config: ProviderConfig) => void;
  verify: (config: ProviderConfig) => Promise<void>;
};

// One row per kind: where the provider lives and how a save proves it works.
const PROVIDER_HANDLERS: Record<ProviderKind, ProviderHandlers> = {
  model: {
    read: (userId) => readProviderConfigs(userId).model,
    write: writeModelConfig,
    verify: verifyModelProvider,
  },
  search: {
    read: (userId) => readProviderConfigs(userId).search,
    write: writeSearchConfig,
    verify: verifySearchProvider,
  },
  tts: { read: readTtsConfig, write: writeTtsConfig, verify: verifySpeech },
};

const saveProviderHandler = (kind: ProviderKind) => async (c: AuthContext) => {
  const providerHandlers = PROVIDER_HANDLERS[kind];
  const userId = c.get("userId");
  const providerInput = parseProvider(await c.req.json<unknown>().catch(() => null));
  if ("error" in providerInput) return c.json({ error: providerInput.error }, 400);
  // A blank key keeps the stored one, so editing a URL need not resend secrets.
  const apiKey = providerInput.body.apiKey || providerHandlers.read(userId)?.apiKey || "";
  if (!apiKey) return c.json({ error: "Add a base URL, model, and API key." }, 400);
  const nextProviderConfig: ProviderConfig = { ...providerInput.body, apiKey };

  try {
    await providerHandlers.verify(nextProviderConfig);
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

  providerHandlers.write(userId, nextProviderConfig);
  return c.json({ provider: summarizeProvider(nextProviderConfig) });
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

settingsRoutes.post("/model", saveProviderHandler("model"));
settingsRoutes.post("/search", saveProviderHandler("search"));
settingsRoutes.post("/tts", saveProviderHandler("tts"));

settingsRoutes.patch("/", async (c) => {
  const parsedSettings = parseSettingsPatch(await c.req.json<unknown>().catch(() => null));
  if ("error" in parsedSettings) return c.json({ error: parsedSettings.error }, 400);
  return c.json({ settings: writeSettings(c.get("userId"), parsedSettings.body) });
});
