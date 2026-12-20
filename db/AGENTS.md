# Database: Postgres 17 + pgvector (no Supabase, D37 / ADR-0008)

Applies to migrations here and to every SQL query in the codebase (data access lives in `packages/core/src/db/`).

## Migrations (dbmate)

- New migration: `pnpm db:new <name>`; apply: `pnpm db:migrate`; undo the last: `pnpm db:rollback`. Local DB: `pnpm db:start` (container from `compose.yaml`).
- Every file has `-- migrate:up` and a working `-- migrate:down`; check both by running migrate → rollback → migrate before committing.
- Never edit a migration that has been committed; add a new one.
- Each `migrate:up` starts with `set local lock_timeout = '5s';` and `set local statement_timeout = '60s';`. squawk (`.squawk.toml`) lints migrations in the pre-commit hook; run `pnpm exec squawk db/migrations/<file>.sql` yourself first.
- Plain SQL only. Lowercase SQL keywords, snake_case names, plural table names.

## Schema conventions

- Telegram ids (`chat_id`, `user_id`) are `bigint`. Telegram guarantees they fit in 52 bits, so the driver may map `int8` to a JS `number`; never to `int4`. Message identity is unique on `(group_id, msg_id)`.
- Chat id changes on supergroup migration (`migrate_to_chat_id`): rows reference our own `groups.id`, not the Telegram chat id.
- Times are `timestamptz`; the clock is passed in from code so tests can fake it.
- Every group-owned table has `group_id` with an index that starts with it.
- Full-text: a generated `tsvector` column with `to_tsvector('russian', ...)` and a GIN index.
- Vectors: `vector(1024)` (bge-m3) plus `embedding_model text not null`. Search filters by `group_id` and `embedding_model`, exact distance, no HNSW in v1 (ADR-0004, Р3).

## Queries (postgres.js)

- Only tagged templates (`sql\`... ${value}\``). No string-built SQL; `sql.unsafe` only for fixed identifiers, never for values.
- Group data is reached only through `forGroup(groupId)`, which adds `group_id = ${groupId}` to every query it offers. Nothing else exports a raw `sql` handle except named system jobs (group lifecycle, labelling timer, retention), which work across groups on purpose.
- Labelling takes work with `for update skip locked`. A card is written in the same transaction as the check that it cites a new message.
- No RLS: only the server connects, with its own non-superuser role.

## Tests and environments

- SQL tests run against the local container in a separate database (`ai_chat_test`), recreated by migrations; never against any shared or production database.
- `.env.local` holds only the local `DATABASE_URL`. A production connection string never goes in this checkout.
