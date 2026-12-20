#!/usr/bin/env bash
# Tests for guard-bash.sh: each case is an expected exit code and a Bash command.
# Run: bash .claude/hooks/guard-bash.test.sh (part of `pnpm check`).
set -u
hook="$(dirname "$0")/guard-bash.sh"
fail=0

check() {
  local want=$1 cmd=$2 got
  jq -n --arg c "$cmd" '{tool_input: {command: $c}}' | "$hook" 2>/dev/null
  got=$?
  if [ "$got" != "$want" ]; then
    printf 'FAIL want %s got %s: %s\n' "$want" "$got" "$cmd"
    fail=1
  fi
}

nl=$'\n'

# Secrets: blocked.
check 2 'cat .env.local'
check 2 'cat .env'
check 2 'source .env'
check 2 'dbmate --env-file .env.local up'
check 2 'cat "/Users/x/ai-chat/.env.local"'
check 2 "bash -c \"cat .env.local\""
# Owner's export: blocked.
check 2 'cat data/export.json'
check 2 'ls data'
check 2 'ls ./data'
check 2 'cd data && ls'
check 2 'cat /Users/x/ai-chat/data/result.json'
check 2 'cat "data/export.json"'
check 2 "bash -c \"cat data/x.json\""
check 2 "bash <<'EOF'${nl}cat data/x.json${nl}EOF"
check 2 "python3 - <<EOF${nl}open('data/x.json')${nl}EOF"
check 2 'cat "data/my export.json"'
check 2 "cat './data/my export.json'"
check 2 'cat "/Users/x/My Projects/ai-chat/data/a.json"'
check 2 'cat "/Users/x/My Projects/ai-chat/.env.local"'
# Commit checks: bypass blocked.
check 2 'git commit --no-verify -m x'
check 2 'git commit -nm x'
check 2 'git commit -m "msg" -n'
check 2 'LEFTHOOK=0 git commit -m x'
check 2 'LEFTHOOK_EXCLUDE=check git commit -m x'

# Allowed.
check 0 'cat .env.example'
check 0 'ls docs'
check 0 'grep -r metadata src'
check 0 'pnpm check'
check 0 'git commit -m "Ignore data/ and .env.local in Biome"'
check 0 'git commit -m "Explain the -n flag"'
check 0 'git commit -m "data/ is ignored by Biome"'
check 0 "echo \"stored data, the plan's decisions\""
check 0 "cat >> AGENTS.md <<'EOF'${nl}- Prefer immutable data; side effects at the edges.${nl}- Secrets live in .env.local; the export in data/.${nl}EOF"
check 0 "git commit -m \"\$(cat <<'EOF'${nl}Guard: ignore prose about data/ and .env.local${nl}${nl}Co-Authored-By: x${nl}EOF${nl})\""

if [ "$fail" = 0 ]; then echo "guard-bash: all cases pass"; fi
exit "$fail"
