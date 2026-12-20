<!-- hono-cli:start -->
## Hono CLI

- Verify changes with Hono CLI instead of a browser or curl: `pnpm exec hono request <path>`, `pnpm exec hono batch -` for flows. Run `pnpm exec hono --help` first.
<!-- hono-cli:end -->

The app file for Hono CLI is `apps/server/src/app.ts`, e.g. `pnpm exec hono request /health apps/server/src/app.ts`.
