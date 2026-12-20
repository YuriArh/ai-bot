<!-- hono-cli:start -->
## Hono CLI

- Verify changes with Hono CLI instead of a browser or curl: `pnpm exec hono request <path>`, `pnpm exec hono batch -` for flows. Run `pnpm exec hono --help` first.
<!-- hono-cli:end -->

The app file for Hono CLI is `apps/server/src/app.ts`, e.g. `pnpm exec hono request /health apps/server/src/app.ts`.

## Engineering principles (all code in this repo)

### Bugs: fix the cause, not the symptom

- Find the root cause before changing code: reproduce the bug, write a test that fails, then fix what makes it fail.
- No workarounds. Do not swallow the error with try/catch, add a special case for one input, add a retry or sleep, loosen a type or a check, skip a test or a hook, or patch the caller to hide a bug in the callee.
- If the cause is outside our code (a library, Telegram, the provider), say so with evidence, and ask the owner before adding any workaround. An agreed workaround gets a comment with the link to the upstream issue and the condition for removing it.
- After two fixes that pass the tests but leave the symptom, stop guessing: collect one more observation (logs, a minimal reproduction) before the next change.

### Design

- **KISS and YAGNI.** Build the simplest thing that meets the current phase of the plan. No abstraction, option or layer for a need the plan does not have yet.
- **DRY means one source of truth for knowledge**: a rule, a type, a constant or a schema lives in one place (zod schemas and Drizzle tables are the source for types). Code that only looks alike is not duplication; extract on the third real repeat, not the second.
- **Clean architecture: dependencies point inward.**
  - Domain: types and rules (group lifecycle, ingestion rules, card validation). Pure functions, no I/O, nothing imported from Hono, grammY, Drizzle, postgres or the AI SDK.
  - Application: use cases (ingest an update, label a chunk, answer a question). They orchestrate the domain and reach the outside only through interfaces they own.
  - Adapters: Hono routes, grammY handlers, the database, the LLM provider, timers. They translate and call use cases; no business rules in them.
  - The composition root (`apps/server/src/index.ts`) wires adapters to use cases. Domain tests need no database or network.
- **DDD, the useful part.**
  - One language: the words in code, database, docs and the bot's texts are the same (group, member, message, card, question). New terms go into `docs/GLOSSARY.md` when they appear.
  - The group is the boundary: every record belongs to exactly one group, and every access is scoped by it (`forGroup`). No operation spans two groups, except the explicit migration of a group's chat id.
  - Value objects for identifiers that are easy to mix up (Telegram chat id, internal group id, message id); parse them at the boundary.
  - Contexts: ingestion, labeling, answering. Each owns the writes to its tables; the others only read.
  - Skip the heavy tactics (a repository per entity, domain events, CQRS) until a real need shows up.
- **SOLID where it pays.** One reason to change per module; depend on interfaces at the boundaries (database, LLM, Telegram), not inside the domain.

### Code

- Parse, don't validate: untrusted input (Telegram updates, initData, model output, env) is parsed with zod at the edge into typed values; inside, trust the types.
- Make invalid states unrepresentable: discriminated unions instead of boolean flags and optional fields that only go together.
- Fail fast on programmer errors; handle expected failures (Telegram 403, a model timeout) explicitly, by type.
- Prefer pure functions and immutable values; side effects at the edges.
- Names say what a thing is; comments say why, never what. No dead or commented-out code.
- Tests check behaviour through public interfaces and fail if it breaks.

## Reviews

- Report only real problems. Each finding is verified against the code, the docs or a run, and has evidence (`file:line`, a quote, a command and its output) and a concrete scenario where it goes wrong.
- Never invent problems to have something to say: no speculative "could be", no style preferences presented as defects, no padding to fill severity levels.
- A finding must matter for this change and this product: it breaks behaviour, security, stored records, the plan's decisions or the rules in these files.
- If you cannot verify something, it is not a finding; at most list it once as an open question with what would settle it.
- If nothing is wrong, say so in one line. A clean review is a valid result.
