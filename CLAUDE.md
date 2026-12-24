# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## What this is

A Telegram bot that stores a group chat's messages, labels them into cards (decisions, facts, disputes), and answers questions about the chat in the group (`@bot …` or a reply to the bot; no commands for now, D57) and in a Telegram mini-app opened from the private chat with the bot. Status: phase 1 of `docs/plan/bot-system-plan.md` (ingestion: schema, `forGroup`, webhook and dev polling, group lifecycle) is closed, see `docs/plan/phase-1-db-ingest.md`; phase 2 (labeling, search, answers in the group, limits, retention, `/health`) is closed, see `docs/plan/phase-2-labeling-search-answers.md` («Итог»); phase 3 (mini-app) is next.

The owner writes in Russian: reply in Russian, and write docs in Russian.

## Commands

```sh
pnpm check                 # typecheck + Biome + knip + jscpd + tests: run before every commit (it must exit 0; needs pnpm db:start)
pnpm deadcode / duplicates # knip (unused files, exports, deps) / jscpd (copy-paste)
pnpm format                # Biome: apply formatting, import order and safe fixes
pnpm dev                   # server in watch mode, dev bot by long polling (D41); reads .env.local
pnpm db:start / db:stop    # local Postgres 17 + pgvector container (compose.yaml)
pnpm db:generate / db:migrate                    # drizzle-kit migration from the schema / apply (forward only)
pnpm db:studio                                   # Drizzle Studio on the local DB (https://local.drizzle.studio)
pnpm export:import <export folder>               # Telegram Desktop JSON export of one chat -> local dev DB (sleeping group)
pnpm label:compare <export folder> [--go]        # price estimate; with --go (owner's «го») 3 models label it -> compare.html beside the export
pnpm --filter @ai-chat/server exec vitest run src/e2e/webhook.test.ts -t "<test name>"   # one test
pnpm exec hono request /health apps/server/src/app.ts                            # call a route
```

Local DB: `postgresql://postgres:postgres@127.0.0.1:54322/ai_chat?sslmode=disable` (Postgres 17, pgvector 0.8.2), set as `DATABASE_URL` in `.env.local`. The answering agent's `sql` tool logs in as `postgresql://ai_chat_analytics:analytics@127.0.0.1:54322/ai_chat?sslmode=disable`, set as `ANALYTICS_DATABASE_URL` (the local password comes from `pnpm db:migrate`).

## Layout and conventions

- pnpm workspace with Turborepo (D42, `turbo.json`): `typecheck`, `test` and `dev` of the packages run through `turbo run` (cached, parallel; a `transit` task carries a change in a package to the packages that depend on it); Biome, the hook test and `db:*` stay root scripts. A test input outside its package must be listed in the task's `inputs`, or the cache goes stale.
- Packages (D43, ADR-0013); dependencies point inward:
  - `apps/server`: Hono HTTP + grammY bot + timers, one process; the composition root. Later `apps/miniapp` (React + Vite, phase 3) and `apps/landing` (last).
  - `packages/domain` (`@ai-chat/domain`): types, rules and use cases, pure; one folder per context (`ingest/`, `labeling/`; answering next). Fake Telegram updates: `@ai-chat/domain/testing`.
  - `packages/db` (`@ai-chat/db`): the only code that touches the database (schema, `createDb` with `forGroup`/`system`, migrator, `migrations/`); implements the domain's store interfaces. Test databases: `@ai-chat/db/testing`.
  - `packages/llm` (`@ai-chat/llm`): the only code that imports the AI SDK and OpenRouter; implements the domain's model interfaces with the privacy routing flags on every request.
  - `packages/env` (`@ai-chat/env`): `loadConfig()` (zod). Errors name the bad variables, never their values. Add new variables there.
  - `packages/typescript-config`: the shared `base.json` every `tsconfig.json` extends.
  - `tools/label-lab` (`@ai-chat/label-lab`): development only, never deployed: export import and the model comparison (D54); its scratch database is `ai_chat_lab`.
- Packages are consumed as TypeScript source: each exports `./src/index.ts`, imports use `.ts` extensions (`allowImportingTsExtensions`, `verbatimModuleSyntax`), nothing is built; `tsx` runs it. TypeScript 7, strict with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`.
- `createApp()` builds routes without side effects so tests use `app.request()`; `index.ts` does the wiring and `serve()`. The default export in `app.ts` exists only for Hono CLI.
- Biome is the linter and formatter (no ESLint/Prettier).
- Plain Postgres, no Supabase (D37, ADR-0008); Drizzle ORM and drizzle-kit migrations (D38, ADR-0009).
- Code rules per area live in folder `AGENTS.md` files, each with a `CLAUDE.md` that imports it: `apps/server` (Hono 5), `apps/miniapp` (React), `packages/domain` (pure domain), `packages/db` (migrations and SQL), `packages/llm` (model calls).

## Standards, hooks and subagents

- Engineering standards (OWASP LLM Top 10, ASVS, RFC 9457, supply chain, logs): `docs/engineering/standards.md`.
- Claude Code hooks block reading `.env*` and `data/` and bypassing commit checks; Biome formats every edited file; at the end of a turn with uncommitted changes, typecheck and Biome must pass. lefthook runs gitleaks, squawk, `pnpm audit` (when the lockfile changed) and `pnpm check` on `git commit`; if it fails, fix the cause, never skip it.
- Subagents: `reviewer` (fresh read-only review of a stage, before the commit that closes it), `docs-checker` (verify a claim about an external API against official docs before relying on it) and `pr-opener` (opens the stage's PR with `gh pr create` from the body file, on haiku at low effort; the main agent never opens a PR itself).

## Architecture rules (from the plan and ADRs)

Read `docs/plan/bot-system-plan.md` (decisions D1–D54, phases, data model, tests 1–25), `docs/architecture/README.md` and `docs/adr/` before changing design. A change of design is a new ADR, not an edit of an accepted one.

- One persistent process: webhook with `secret_token` and `max_connections = 1` in production, long polling in dev (D41); a timer labels chunks once a conversation goes quiet; answers go through a `questions` table with an in-memory queue (≤3), and unfinished questions resume after restart.
- Every data access is scoped by group through `forGroup(groupId)`. `group_id` comes only from the verified route, never from the model or request body.
- Mini-app auth: Telegram `initData` checked on every request (`Authorization: tma <initData>`), plus `getChatMember` (5-minute cache). No sessions.
- Labeling: windows of up to 50 new + 8 earlier messages; one model call assigns messages to topics (with the memory of open topics) and returns cards; the window is claimed with a lease, never the group row (ADR-0014).
- Search: Postgres full-text (`russian`) top-20 + exact per-group vector search top-20 (no HNSW in v1) over topics and cards, merged with RRF, top-20 to the agent (ADR-0016). Store `embedding_model` with every vector and never mix models.
- The agent has six read-only tools; `sql` runs as a separate login role on `security_barrier` views with `set_config` revoked (ADR-0015). Cited sources must come from ids the tools returned in that answer. A card counts only if it cites a new message. Sources are quotes with author and date; supergroups also get a message link (basic groups have none, and a supergroup migration changes the chat id).
- LLM and embeddings via Vercel AI SDK + OpenRouter, with providers that neither train on nor store data (`data_collection: "deny"`, `zdr: true`).

## Owner's rules

- Work goes on a branch per stage (`stage/<name>`), never on `main`. Commit there; at the end of the stage write the PR description (what changed, how it was checked, what `reviewer` found, which files to read closely). The owner pushes the branch, `pr-opener` opens the PR, and the owner reads the diff and merges it. Agents never push and never merge.

- Secrets live in `.env.local` (gitignored), put there by the owner; never ask for them in chat. Production keys never enter this checkout.
- Anything touching real chats, real users or the owner's chat export (`data/`, gitignored) runs only after the owner says «го».
- Use the dev bot with privacy mode disabled before it is added to a group; the production bot comes in phase 4.
