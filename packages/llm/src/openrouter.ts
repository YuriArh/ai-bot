import { createOpenRouter, type OpenRouterProviderOptions } from "@openrouter/ai-sdk-provider";

type Reasoning = NonNullable<OpenRouterProviderOptions["reasoning"]>;

// Every request goes only to providers that neither store nor train on the data and support every
// parameter sent, so one that would ignore the JSON schema is skipped.
export function openRouter(apiKey: string, fetch?: typeof globalThis.fetch | undefined) {
  const provider = createOpenRouter({ apiKey, compatibility: "strict", ...(fetch && { fetch }) });
  const privacy = { data_collection: "deny" as const, zdr: true, require_parameters: true };
  const routing = { provider: privacy, usage: { include: true } };
  return {
    chat: (model: string, settings: { reasoning?: Reasoning } = {}) =>
      provider.chat(model, { ...routing, ...settings }),
    // The embedding settings type of provider 3.1.0 has no `zdr` (its chat settings do), so the
    // routing goes in `extraBody`, which is sent as is and replaces `provider`.
    embedding: (model: string) =>
      provider.textEmbeddingModel(model, { extraBody: { provider: privacy } }),
  };
}

/** OpenRouter reports a call's price in its provider metadata when usage accounting is on. */
export function costOf(meta: unknown): number | null {
  const cost = (meta as { openrouter?: { usage?: { cost?: unknown } } } | undefined)?.openrouter
    ?.usage?.cost;
  return typeof cost === "number" ? cost : null;
}
