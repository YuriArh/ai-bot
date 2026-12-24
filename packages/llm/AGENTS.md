# packages/llm (@ai-chat/llm): model calls over OpenRouter (D45)

The only package that imports the Vercel AI SDK (`ai`) and `@openrouter/ai-sdk-provider`; Biome's import restriction and `boundary.test.ts` keep it that way. It implements the model interfaces of `@ai-chat/domain` (`LabelingModel` now; the answering agent and embeddings in phase 2 steps 2–3). Prompts and answer schemas live in the domain, not here.

- Every request goes through `openRouter()` in `src/openrouter.ts`: `provider: { data_collection: "deny", zdr: true, require_parameters: true }` and usage accounting. Never build a provider or a model elsewhere; `labeling-model.test.ts` checks the flags on the wire.
- Structured output is `json_schema` with `strict: true` (the provider's default). A schema that a provider cannot enforce makes OpenRouter refuse the route, not ignore the schema.
- Never send `response_format` together with tools: it binds every step to the answer's JSON, and the model answers without calling a tool (seen live with DeepSeek, D60). The answering agent ends with the domain's `ANSWER_TOOL`, a tool without `execute` whose input is the answer, under `toolChoice: "required"` (the last step may call only it); only a valid `answer` ends the loop, since the provider does not hold tool inputs to the schema, and an invalid one goes back to the model as a tool error. Usage is counted in `onLanguageModelCallEnd`, so a call the SDK refuses (text where a tool call was required) still counts.
- Every call has a timeout and `maxOutputTokens`, and `maxRetries: 0`: a retry costs money, so the caller's schedule decides it.
- An answer that misses the schema is an expected, paid result: return it as it came, with its usage, for the domain to reject and ask again.
- Tests never reach the network: pass `fetch`. Live calls run only after the owner's «го».
