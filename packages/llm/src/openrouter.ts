import { createOpenRouter, type OpenRouterProviderOptions } from "@openrouter/ai-sdk-provider";

type Reasoning = NonNullable<OpenRouterProviderOptions["reasoning"]>;

/**
 * The only way this codebase reaches a model provider. Every request is routed only to providers
 * that neither store nor train on the data, and that support every parameter sent (a provider
 * that would ignore the JSON schema is skipped, not used).
 */
export function openRouter(apiKey: string, fetch?: typeof globalThis.fetch) {
  const provider = createOpenRouter({ apiKey, compatibility: "strict", ...(fetch && { fetch }) });
  const routing = {
    provider: { data_collection: "deny" as const, zdr: true, require_parameters: true },
    usage: { include: true },
  };
  return {
    chat: (model: string, settings: { reasoning?: Reasoning } = {}) =>
      provider.chat(model, { ...routing, ...settings }),
  };
}
