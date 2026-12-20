---
name: verify
description: How to verify changes in this repo at their runtime surface (Claude Code hooks, the Hono server).
---

# Verify in ai-chat

## Claude Code hooks (`.claude/hooks/guard-bash.sh`)

The surface is the live session: the hook runs on every Bash tool call, so issue real commands and read whether Claude Code blocks them.

- Probe only paths under the session scratchpad (e.g. `<scratchpad>/data/none.json`, `<scratchpad>/.env.local`). The hook matches the names anywhere, so a block is still observed, and nothing of the owner's export or secrets is touched even if the hook lets it through. Never probe with the real `data/` or `.env.local`: the owner rejects those calls.
- Allow path: a heredoc that writes prose mentioning `data/` and `.env.local` to a scratch file must run.
- Commit bypass: `git commit --dry-run --no-verify -m x` must be blocked by the hook.
- Gotcha: some probes (e.g. `git commit --dry-run` with a prose message) are denied by the auto-mode classifier, not by the hook; that says nothing about the hook. A real commit through Bash with a heredoc message is the live evidence for the prose case.

## Server

`pnpm exec hono request /health apps/server/src/app.ts` (see root `AGENTS.md`).
