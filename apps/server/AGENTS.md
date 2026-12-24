# Hono (v5) in apps/server

Checked against hono.dev docs and `docs/MIGRATION.md` (v4 → v5), read 2026-12-20. Hono is 5.x: do not use v4-only APIs from memory.

## Structure and types

- Routes are built in `createApp()` (`src/app.ts`) with no side effects: no DB connection, no bot start, no timers. Dependencies (db, bot, clock) come in as arguments; `src/index.ts` wires them and calls `serve()`.
- One sub-router per area (`health`, `webhook`, `api/groups`, …), each a chained `new Hono().get(...).post(...)`, mounted with chained `.route()`. Chaining keeps the RPC type: `export type AppType = typeof routes`. A handler added without chaining, or a `.then()` chain, loses the type the mini-app client (`hc<AppType>`) relies on.
- Routes follow the REST rules in the root `AGENTS.md` (resources, methods, status codes). The mini-app API returns `c.json(...)` with explicit statuses, and errors as RFC 9457 problem details (`c.json(problem, 404)` with `application/problem+json`), not `c.notFound()`, which is untyped.

## Input

- Validate every input with `@hono/zod-validator` (`zValidator("json" | "query" | "param" | "header", schema)`) and read it with `c.req.valid(...)`. `c.req.json()` is `Promise<unknown>` in v5; do not cast it.
- `json`/`form` validation sees `{}` without a matching `Content-Type`; tests must set it. Header keys in schemas are lowercase.
- `group_id` comes from the route param after the membership check, never from the body or the model.

## Auth

- Mini-app routes sit behind one middleware that verifies `Authorization: tma <initData>` (HMAC with the bot token, `auth_date` freshness) and puts the Telegram user on `c.var` (typed `Variables`). Group routes add `getChatMember` membership (5-minute cache) and then hand only `forGroup(groupId)` to the handler.
- The Telegram webhook route checks `X-Telegram-Bot-Api-Secret-Token` against `TELEGRAM_WEBHOOK_SECRET` with a constant-time comparison and answers fast (target < 1 s): store the update, do the work after.

## Errors

- Throw `HTTPException` (`hono/http-exception`) for expected failures. One `app.onError`: return `err.getResponse()` for `HTTPException`; otherwise log and return a generic 500 with no internal detail. In v5, thrown non-`Error` values also reach `onError` (original in `err.cause`).
- `c.json()` throws on `undefined`, functions and symbols in v5: never pass a possibly-undefined value.

## Streaming

- Answers stream with `streamSSE`/`streamText` from `hono/streaming` (or the AI SDK's stream response). Errors inside the stream callback do not reach `onError`: pass the third `onError` argument and write an error event. Stop work when `stream.aborted`.

## Testing and checking

- Tests are end to end (root `AGENTS.md`, reverse pyramid): `app.request(path, init)` or `testClient(app)` from `hono/testing` against the real test database, with only the Telegram Bot API and OpenRouter faked at the HTTP level. No real network.
- To try a route by hand: `pnpm exec hono request <path> apps/server/src/app.ts` (see AGENTS.md).
- Runtime adapter is `@hono/node-server`; v5 needs Node ≥ 22.12 and ESM.
