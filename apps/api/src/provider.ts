import { downloadAsset } from "./assets.ts";
import {
  getCircuitBreaker,
  type CircuitStateChange,
} from "./circuit-breaker.ts";
import { readProviderConfigs } from "./db.ts";
import type { AgentProviders } from "./graph.ts";
import { chatCompletion, isProviderFailure, type ProviderConfig } from "./llm.ts";
import { searchWeb } from "./search.ts";
import { trace } from "./trace.ts";

export type ProviderIdentity = {
  model: { host: string; name: string };
  search?: { host: string; name: string };
};

// Host and model name only: enough to identify a provider in the log without
// exposing the endpoint path or the key.
const safeHost = (raw: string) => {
  try {
    return new URL(raw).host;
  } catch {
    return "invalid";
  }
};

// One breaker per provider identity, shared across cards and runs.
const breakerKey = (kind: "model" | "search", config: ProviderConfig) =>
  `${kind}:${safeHost(config.baseUrl)}:${config.model}`;

const logCircuitChange = (change: CircuitStateChange) => {
  trace
    .span("circuit.state", {
      circuit: change.name,
      from: change.from,
      to: change.to,
      failures: change.failures,
      cooldownMs: change.cooldownMs,
      retryAt: change.openUntil ?? null,
      error: change.error instanceof Error ? change.error.message : null,
    })
    .end();
};

const breakerOptions = (label: "Model" | "Search") => ({
  failureThreshold: 3,
  // Model calls are cheap to retry; search is usually the slower dependency.
  cooldownMs: label === "Model" ? 15_000 : 30_000,
  cooldownFactor: 2,
  maxCooldownMs: label === "Model" ? 120_000 : 300_000,
  label,
  isFailure: isProviderFailure,
  onStateChange: logCircuitChange,
});

export function providersForCard(
  userId: string,
  cardId: string,
): AgentProviders & { summary: ProviderIdentity } {
  const { model: modelConfig, search: searchConfig } = readProviderConfigs(userId);
  if (!modelConfig) throw new Error("Model not configured. Add one in Settings.");

  const modelBreaker = getCircuitBreaker(
    breakerKey("model", modelConfig),
    breakerOptions("Model"),
  );
  const searchProviders = searchConfig
    ? (() => {
        const config = searchConfig;
        const breaker = getCircuitBreaker(breakerKey("search", config), breakerOptions("Search"));
        return {
          search: (query: string, signal?: AbortSignal) =>
            breaker.run(() => searchWeb(config, query, signal)),
        };
      })()
    : {};

  return {
    model: (messages, options) =>
      modelBreaker.run(() => chatCompletion(modelConfig, messages, options)),
    ...searchProviders,
    asset: (url, signal) => downloadAsset(cardId, url, signal),
    summary: {
      model: { host: safeHost(modelConfig.baseUrl), name: modelConfig.model },
      ...(searchConfig
        ? {
            search: {
              host: safeHost(searchConfig.baseUrl),
              name: searchConfig.model,
            },
          }
        : {}),
    },
  };
}
