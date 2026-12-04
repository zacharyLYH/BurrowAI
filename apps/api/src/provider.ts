import { downloadAsset } from "./assets.ts";
import { readProviderConfigs } from "./db.ts";
import type { AgentProviders } from "./graph.ts";
import { chatCompletion } from "./llm.ts";
import { searchWeb } from "./search.ts";

export function providersForCard(userId: string, cardId: string): AgentProviders {
  const { model: modelConfig, search: searchConfig } = readProviderConfigs(userId);
  if (!modelConfig) throw new Error("Model not configured. Add one in Settings.");
  return {
    model: (messages, options) => chatCompletion(modelConfig, messages, options),
    search: searchConfig
      ? (query, signal) => searchWeb(searchConfig, query, signal)
      : undefined,
    asset: (url, signal) => downloadAsset(cardId, url, signal),
  };
}
