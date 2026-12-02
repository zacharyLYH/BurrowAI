import { downloadAsset } from "./assets.ts";
import { readProviderConfigs } from "./db.ts";
import type { AgentProviders } from "./graph.ts";
import { chatCompletion } from "./llm.ts";
import { searchWeb } from "./search.ts";

export function agentProviders(userId: string, nodeId: string): AgentProviders {
  const { model, search } = readProviderConfigs(userId);
  if (!model) throw new Error("Model not configured. Add one in Settings.");
  return {
    model: (messages, options) => chatCompletion(model, messages, options),
    search: search ? (query, signal) => searchWeb(search, query, signal) : undefined,
    asset: (url, signal) => downloadAsset(nodeId, url, signal),
  };
}
