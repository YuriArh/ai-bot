#!/usr/bin/env bash
# Stop: before Claude ends a turn with uncommitted code, typecheck and Biome must pass.
# Exit 2 sends the errors back to Claude, which has to fix them before it stops.
if [ "$(jq -r '.stop_hook_active // false')" = "true" ]; then exit 0; fi
cd "$CLAUDE_PROJECT_DIR" || exit 0

changed=$({ git diff --name-only HEAD; git ls-files --others --exclude-standard; } |
  grep -E '\.(ts|tsx|json|jsonc)$' | sort -u | while read -r f; do [ -f "$f" ] && echo "$f"; done)
[ -z "$changed" ] && exit 0

out=$( { pnpm exec turbo run typecheck --output-logs=errors-only &&
  echo "$changed" | xargs pnpm exec biome check --no-errors-on-unmatched --files-ignore-unknown=true; } 2>&1 )
if [ $? -ne 0 ]; then
  echo "Typecheck or Biome fails on the uncommitted changes; fix it before finishing:" >&2
  echo "$out" | tail -40 >&2
  exit 2
fi
exit 0
