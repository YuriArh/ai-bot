# Hono (v5) in apps/server

Checked against hono.dev docs and `docs/MIGRATION.md` (v4 → v5), read 2026-12-20. Hono is 5.x: do not use v4-only APIs from memory.

## Structure and types

- Routes are built in `createApp()` (`src/app.ts`) with no side effects: no DB connection, no bot start, no timers. Dependencies (db, bot, clock) come in as arguments; `src/index.ts` wires them and calls `serve()`.
- One sub-router per area (`health`, `webhook`, `api/groups`, …), each a chained `new Hono().get(...).post(...)`, mounted with chained `.route()`. Chaining keeps the RPC type: `export type AppType = typeof routes`. A handler added without chaining, or a `.then()` chain, loses the type the mini-app client (`hc<AppType>`) relies on.
- Routes follow the REST rules in the root `AGENTS.md` (resources, methods, status codes). The mini-app API returns `c.json(...)` with explicit statuses, and errors as RFC 9457 problem details (`c.json(problem, 404)` with `application/problem+json`), not `c.notFound()`, which is untyped.

## Example: write routes like this

The owner's model is a small Hono app that reads top down: one sub-router per resource, middleware with `.use()`, each handler a few lines, sub-routers mounted with `.route()`. Ours keeps that shape with the rules of this file: chained (the RPC type), input through `zValidator`, errors as problem details, auth by `initData` instead of basic auth.

```ts
const NewQuestion = z.object({ text: z.string().min(1).max(1000) });
const Page = z.object({ cursor: z.string().optional() });

const questions = new Hono<Env>()
  .get("/", zValidator("query", Page), async (c) => {
    const page = await c.var.group.questions.list(c.req.valid("query"));
    return c.json(page, 200);
  })
  .post("/", zValidator("json", NewQuestion), async (c) => {
    const question = await c.var.group.questions.create(c.req.valid("json"));
    c.header("Location", `${c.req.path}/${question.id}`);
    return c.json(question, 201);
  })
  .get("/:questionId", zValidator("param", QuestionParam), async (c) => {
    const question = await c.var.group.questions.get(c.req.valid("param").questionId);
    if (!question) return problem(c, 404, "Question not found");
    return c.json(question, 200);
  });

const groups = new Hono<Env>()
  .use(telegramAuth)
  .use("/:groupId/*", membership)
  .route("/:groupId/questions", questions);

const app = new Hono().route("/", health).route("/api/groups", groups);
app.onError(internalError);
```

- A handler reads its valid input, calls one store or use case, and returns a status; a rule it needs lives in `@ai-chat/domain`, not in the handler.
- No conditional spreads (`...(x && { x })`) to pass an optional value: the option's type takes `| undefined` and the value is passed as it is. A spread stays only at a library whose types refuse `undefined` (`packages/llm/src/openrouter.ts`).
- The wiring reads the same way: `src/server.ts` builds the database, the bot, the queue, the timers and the app in order, one line each, and `src/index.ts` only reads the config, calls it and serves it.

## Layout of src

- `index.ts` the process (config, `serve()`, signals); `server.ts` the composition root `startServer()`; `app.ts` the routes and `AppType`.
- Folders by adapter, not by context (the contexts live in `packages/domain`): `telegram/` (bot, questions, answer queue, webhook or polling), `jobs/` (what the timers run, plain async functions), `http/` (route groups and errors), `testing/` (the stand), `e2e/` (the tests).
- Everything the server opens is deferred on one `AsyncDisposableStack` in `startServer`, right after it is opened; `stop()` disposes it in reverse. No `stops` arrays passed around, no hand-written shutdown order.
- Timers go through `repeat(clock, background)` (`clock.ts`): it runs the task at once, then every period, and skips a tick while the last run is going. A job never touches timers.
- The config is complete or the process does not start: no optional dependency, no "disabled" mode. Webhook or polling is the `Updates` union from `@ai-chat/env` (D41).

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

- Tests are end to end (root `AGENTS.md`, reverse pyramid), in `src/e2e/` on the stand `src/testing/world.ts`: `startWorld()` runs `startServer()` whole against the test database, with only the Telegram Bot API and OpenRouter faked at the HTTP level (`fetch`) and a clock the test moves (`advance` fires the timers). A test posts updates to the webhook, moves the clock, and checks what leaves: the Bot API calls, the rows, `/health`. No real network.
- A new scenario goes on the stand; build the app or the bot by hand only for what the stand cannot reach (a database that is down).
- To try a route by hand: `pnpm exec hono request <path> apps/server/src/app.ts` (see «Hono CLI» below).
- Runtime adapter is `@hono/node-server`; the repo runs on Node 26 (`.nvmrc`), ESM.

<!-- hono-cli:start -->
## Hono CLI

- Verify changes with Hono CLI instead of a browser or curl: `pnpm exec hono request <path>`, `pnpm exec hono batch -` for flows. Run `pnpm exec hono --help` first.
<!-- hono-cli:end -->

The app file for Hono CLI is `apps/server/src/app.ts`, e.g. `pnpm exec hono request /health apps/server/src/app.ts`.

## HTTP API: RESTful

- The server's HTTP API (the mini-app API and any later one) follows REST: paths name resources as plural nouns (`/api/groups/:groupId/questions`), never verbs; an action is a resource you create (`POST /questions`, not `/ask`).
- Methods keep their meaning: `GET` reads and changes nothing, `POST` creates, `PATCH` changes part of a resource, `PUT` replaces it, `DELETE` removes it; `PUT` and `DELETE` are idempotent.
- Status codes say what happened: `200`, `201` with `Location`, `204`, `400`/`422` bad input, `401` no valid `initData`, `403` not a member, `404`, `409` conflict. Errors are RFC 9457 `application/problem+json`.
- Collections are paged with a cursor in the query string. No version prefix while the mini-app is the only client and ships with the server.
- Endpoints whose shape someone else defines (the Telegram webhook, `/health`) are not resources and keep that shape.
