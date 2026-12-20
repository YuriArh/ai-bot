# packages/core

Shared code: env config (`src/config.ts`), the ingestion domain (`src/ingest/`: Telegram update parsing, decisions, group lifecycle rules, the `ingestUpdate` use case over a store interface; pure, no database imports) and data access (`src/db/`, the only place that touches the database). SQL and data-access rules: `db/AGENTS.md` at the repository root.

- `@ai-chat/core` exports only what the server needs (`boundary.test.ts` lists it). Test helpers are separate entries: `@ai-chat/core/testing` (test databases) and `@ai-chat/core/testing/updates` (fake Telegram updates).
- Tests: `*.test.ts` run without a database (vitest project `unit`); `*.db.test.ts` run against `ai_chat_test` (project `db`).
