# ai-chat

A Telegram bot that keeps a group chat's history and answers questions about it: what was decided, whether something was said, when people argued. It stores the group's messages, labels them into cards (decisions, agreements, disputes, facts) and answers in the group (mention the bot or reply to it) and in a Telegram mini-app opened from the private chat with the bot. Every answer cites its sources: quotes with author and date.

**Status:** phase 1 of [the plan](docs/plan/bot-system-plan.md) is built: the schema, group-scoped data access and ingestion (messages, edits, the group lifecycle, the supergroup migration). It has been checked live with a development bot. Labeling, search and answers are phase 2.

The project documents are in Russian; code, commit messages and agent instructions are in English.

## How it works

- **One process** (`apps/server`): a Hono HTTP server, a grammY bot and timers.
  - In production, Telegram sends updates by webhook with a secret token and `max_connections = 1`.
  - In development, the bot uses long polling instead, so no tunnel or public address is needed.
- **Ingestion.**
  - Each update is parsed with zod and turned into one decision: save, edit, migrate, retitle, joined, left or skip.
  - When the bot is added to a group, it posts one notice that it keeps the messages.
  - When the bot is removed, the group's data is deleted after 7 days. If the bot is added back within that time, the group gets its history back.
- **The group is the boundary.**
  - Every record belongs to one group.
  - Every query goes through `forGroup(groupId)`.
  - The group id comes only from a verified route, never from a request or the model.
- **Planned (phase 2):**
  - When a conversation goes quiet, a timer labels it into cards.
  - Search is hybrid: Postgres full-text (`russian`) plus exact per-group vector search, merged with reciprocal rank fusion.
  - Answers come from an agent with six read-only tools. Models run through OpenRouter, with providers that neither store nor train on the data.

## Layout

pnpm workspace with Turborepo. Packages are consumed as TypeScript source; nothing is built.

| Path                         | Package                      | What                                                                       |
| ---------------------------- | ---------------------------- | -------------------------------------------------------------------------- |
| `apps/server`                | `@ai-chat/server`            | HTTP routes, the bot, timers; the composition root                         |
| `packages/domain`            | `@ai-chat/domain`            | Pure domain and use cases, a folder per context (`ingest/` now)            |
| `packages/db`                | `@ai-chat/db`                | Drizzle schema, `createDb` (`forGroup`, `system`), migrator, `migrations/` |
| `packages/env`               | `@ai-chat/env`               | `loadConfig()`: environment variables parsed with zod                      |
| `packages/typescript-config` | `@ai-chat/typescript-config` | Shared `tsconfig` base                                                     |
| `docs/`                      |                              | Plan, architecture, ADRs, engineering standards (Russian)                  |

## Stack

- Node 22 and TypeScript 7 (strict), run with `tsx`.
- Hono 5, grammY.
- Postgres 17 with pgvector, Drizzle ORM and drizzle-kit.
- Vitest, Biome, Turborepo, lefthook (gitleaks, squawk, the full check on every commit).

## Getting started

Requires Node 26.15+ (`.nvmrc`), pnpm 12 and Docker.

```sh
pnpm install
pnpm db:start      # local Postgres 17 + pgvector on 127.0.0.1:54322
pnpm db:migrate    # apply migrations
pnpm check         # typecheck + Biome + tests (needs the database container)
```

To run the bot, create `.env.local` in the repository root. It is gitignored. It needs:

- `DATABASE_URL`: `postgresql://postgres:postgres@127.0.0.1:54322/ai_chat?sslmode=disable`
- `TELEGRAM_BOT_TOKEN`: a development bot from @BotFather, with privacy mode disabled before it is added to a group.

Then start the server:

```sh
pnpm dev           # server in watch mode, the bot by long polling
```

Without a token the server serves only `/health`.

## Commands

| Command                          | What                                                         |
| -------------------------------- | ------------------------------------------------------------ |
| `pnpm check`                     | Typecheck, lint and all tests; must pass before every commit |
| `pnpm format`                    | Apply Biome formatting and safe fixes                        |
| `pnpm dev`                       | Server in watch mode, dev bot by long polling                |
| `pnpm db:start` / `pnpm db:stop` | Start or stop the local database container                   |
| `pnpm db:generate`               | Write a migration from the schema                            |
| `pnpm db:migrate`                | Apply migrations (forward only)                              |
| `pnpm db:studio`                 | Drizzle Studio on the local database                         |

## Decisions

Design decisions are numbered (D1–D54) in [the plan](docs/plan/bot-system-plan.md) and recorded as [ADRs](docs/adr/). Code rules for agents and people are in [AGENTS.md](AGENTS.md) and in the `AGENTS.md` file of each package.
