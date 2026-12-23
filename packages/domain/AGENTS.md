# packages/domain (@ai-chat/domain)

The domain and its use cases (root `AGENTS.md`, Engineering principles): types and rules of each context, in one folder per context. `ingest/`: Telegram update parsing (zod), `normalize` to a decision, the group lifecycle rules, and the `ingestUpdate` use case over the store interfaces it owns (`IngestStore`, `GroupStore`). `labeling/`: the window, the prompt and the model's answer schema (`LABELING_PROMPT_VERSION`), `checkAnswer` (the rules the model is only asked to follow), the `labelNextWindow` use case over `LabelingStore` and `LabelingModel`, and `embedPending` (vectors of topics and cards after labeling) over `EmbeddingStore` and `Embedder`. `answering/`: the search contract (`SearchStore`, D50); the agent joins next.

- Pure: no database, Hono, grammY or AI SDK. The only runtime dependency is zod; `@ai-chat/db` and `@ai-chat/llm` implement the interfaces, the server wires them. Biome's import restriction and the missing dependencies keep it that way.
- Ids that are easy to mix up are branded zod types (`ids.ts`), parsed at the edge.
- Tests need no database or network (`*.test.ts`). Fake updates for every package's tests: `@ai-chat/domain/testing`.
- `index.ts` exports what other packages use; nothing else leaves the package.
