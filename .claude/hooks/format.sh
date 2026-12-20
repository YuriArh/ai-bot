#!/usr/bin/env bash
# PostToolUse(Edit|Write): format the changed file with Biome. Never blocks.
f=$(jq -r '.tool_input.file_path // ""')
case "$f" in
  *.ts|*.tsx|*.js|*.jsx|*.json|*.jsonc|*.css) ;;
  *) exit 0 ;;
esac
cd "$CLAUDE_PROJECT_DIR" || exit 0
pnpm exec biome check --write --no-errors-on-unmatched "$f" >/dev/null 2>&1 || true
exit 0
