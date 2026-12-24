# packages/db (@ai-chat/db): Postgres 17 + pgvector, Drizzle ORM (D37, D38; ADR-0008, ADR-0009)

Applies to migrations here (`migrations/`) and to every SQL query in the codebase: data access lives only in this package. It implements the store interfaces of `@ai-chat/domain` and exports `createDb` plus types; test helpers are `@ai-chat/db/testing`.

## Migrations (drizzle-kit)

- The schema is `packages/db/src/schema.ts`. Change it, then `pnpm db:generate` writes the SQL migration into `packages/db/migrations` (with `meta/`); commit both. Apply with `pnpm db:migrate`. Local DB: `pnpm db:start` (container from `compose.yaml`).
- Forward only: no rollback. A mistake is fixed by a new migration. Never edit or regenerate a migration that has been committed.
- drizzle-kit asks about renames interactively, and agents cannot answer: write renames by hand with `pnpm db:generate --custom --name=<name>`, as for extensions (`create extension`).
- Roles, grants and views are not generated either: they are written by hand in a custom migration (`0008_analytics.sql`: the `analytics` views, the `ai_chat_analytics` role created only if missing, since roles belong to the whole server, and `set_config` revoked from `PUBLIC`, which needs a superuser at migration). Its password never goes in a migration: the local container gets `analytics` from `pnpm db:migrate` and the test setup.
- The one edit allowed in a generated migration before it is committed: `NOT VALID` on a `CHECK` added together with new, empty columns (squawk's `constraint-missing-not-valid`), with a comment saying why. Every existing row passes, new and updated rows are checked all the same; the constraint just stays `convalidated = false`. Example: `0007`.
- The migrator (`packages/db/src/migrate.ts`) runs all new files in one transaction with `lock_timeout` 5 s and `statement_timeout` 60 s on its connection; files carry no timeouts. squawk (`.squawk.toml`) lints migrations in the pre-commit hook; run `pnpm exec squawk packages/db/migrations/<file>.sql` yourself first.
- snake_case names, plural table names, `bigint` identity keys, `timestamptz` only.

## Schema conventions

- Telegram ids (`chat_id`, `user_id`) are `bigint`. Telegram guarantees they fit in 52 bits, so the driver may map `int8` to a JS `number`; never to `int4`. Message identity is unique on `(group_id, tg_chat_id, msg_id)`: a message id is unique only inside one chat, and a supergroup migration starts a new chat.
- Chat id changes on supergroup migration (`migrate_to_chat_id`): rows reference our own `groups.id`, not the Telegram chat id.
- Times are `timestamptz`; the clock is passed in from code so tests can fake it.
- Every group-owned table has `group_id` with an index that starts with it.
- Full-text: a generated `tsvector` column with `to_tsvector('russian', ...)` and a GIN index. `topics.tsv` is written with the row instead: it joins the `entities` array, and `array_to_string` is not immutable.
- Vectors: `vector(1024)` (bge-m3) plus `embedding_model text`, both null until the embedding job (`src/embedding.ts`) fills them, and paired by a check. A change of a topic clears its vector and its cards' (a card's vector carries its topic's title); the job saves a vector only if the row's `xmin` is unchanged since it read the text. Search (`src/search.ts`) filters by `group_id` and `embedding_model`, exact distance, no HNSW in v1 (ADR-0004, Р3).

## Queries (Drizzle + postgres.js)

- The Drizzle query builder, or Drizzle's `sql` tagged template for what it cannot express. No string-built SQL; `sql.unsafe`/`sql.raw` only for fixed identifiers, never for values.
- The driver, Drizzle and the schema are imported only inside `packages/db/` (Biome `noRestrictedImports`, checked by `boundary.test.ts`). `createDb(url)` returns `forGroup(groupId)`, whose every method is scoped by `group_id`, `system`: named jobs that work across groups on purpose (group lifecycle, retention), and `labeling`: the labeling job, which picks the next group that is due and then works inside it. No raw handle leaves the module.
- A store is a table of its methods (`questions.ts`): each method is a top-level function that takes the connection and, in `forGroup`, the group id, so no function grows into the whole store.
- A new `forGroup` method gets a case in `for-group.db.test.ts`; the test fails until it does.
- Labelling (`src/labeling.ts`; the window is read in `labeling-read.ts` and saved in `labeling-save.ts`; ADR-0014) claims a window, never the group row: every saved message updates `groups.last_message_at`, so a lock there would stop ingestion. One running window per group is enforced by the unique index `chunks_one_running_per_group`; an earlier window is taken over with `for update skip locked`. The model is called with no transaction open; the save checks the lease and replaces only that window's cards and assignments.
- No RLS: only the server connects, with its own non-superuser role.
- The answering agent's `sql` tool (`src/analytics.ts`, ADR-0015) connects with `ANALYTICS_DATABASE_URL` as `ai_chat_analytics`, which can only read the `analytics` views; one statement (extended protocol) in a read-only transaction after `SET LOCAL app.group_id`, 3 s timeout, 200 rows. Every view filters by `app.group_id` and shows nothing when it is unset. A new view gets cases in `analytics.db.test.ts`.

## Tests and environments

- SQL tests run against the local container in separate databases (`ai_chat_test` for this package, `ai_chat_server_test` for the server), recreated by migrations in vitest's global setup; never against any shared or production database. Test files that use a database run one at a time. `pnpm check` needs the container (`pnpm db:start`).
- `.env.local` holds the local `DATABASE_URL` and the dev bot's token. A production connection string never goes in this checkout.
