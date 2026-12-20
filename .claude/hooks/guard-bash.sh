#!/usr/bin/env bash
# PreToolUse(Bash): block shell access to secrets and the owner's export, and hook bypass.
# Owner's rules in CLAUDE.md; standards in docs/engineering/standards.md.
cmd=$(jq -r '.tool_input.command // ""')
b='(^|[[:space:]"'"'"'=<>|;&(/])'
if printf '%s' "$cmd" | grep -Eq "${b}\.env(\.[A-Za-z0-9_-]+)?([[:space:]\"';|&)]|$)" \
  && ! printf '%s' "$cmd" | grep -Eq "${b}\.env\.example([[:space:]\"';|&)]|$)"; then
  echo "Blocked: .env files hold secrets; the agent does not read them (CLAUDE.md, owner's rules)." >&2; exit 2
fi
if printf '%s' "$cmd" | grep -Eq "${b}(\./)?data(/|[[:space:]\"';|&)]|$)"; then
  echo "Blocked: data/ holds the owner's chat export; it is used only after the owner says «го»." >&2; exit 2
fi
if printf '%s' "$cmd" | grep -Eq 'git([[:space:]]+-[^[:space:]]+)*[[:space:]]+commit\b.*(--no-verify|[[:space:]]-[a-zA-Z]*n)' \
  || printf '%s' "$cmd" | grep -Eq 'LEFTHOOK=0|LEFTHOOK_EXCLUDE'; then
  echo "Blocked: commits go through the pre-commit checks; do not bypass them." >&2; exit 2
fi
exit 0
