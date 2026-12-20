#!/usr/bin/env bash
# PreToolUse(Bash): block shell access to secrets and the owner's export, and hook bypass.
# Owner's rules in CLAUDE.md; standards in docs/engineering/standards.md.
raw=$(jq -r '.tool_input.command // ""')
# Text the command only writes (heredoc bodies, quoted strings with spaces such as commit
# messages) is not a path: drop it before matching. Keep it when a shell or interpreter
# runs it (`bash <<EOF`, `python - <<EOF`, `bash -c "..."`, `eval "..."`).
cmd=$(RAW="$raw" perl -0777 -e '
  my $s = $ENV{RAW};
  my $run = qr/(?:^|[\s;&|(])(?:ba|z|da|k)?sh|python3?|node|perl|ruby|eval/;
  $s =~ s{([^\n]*?)<<-?[ \t]*(["\x27]?)(\w+)\2([^\n]*)\n(.*?)\n[ \t]*\3[ \t]*(?=\n|\z)}
         { my ($pre, $q, $tag, $rest, $body) = ($1, $2, $3, $4, $5);
           "$pre<<$q$tag$q$rest\n" . ($pre =~ $run ? $body : "") . "\n$tag" }gse;
  # A quoted string is a path, not text, if its first word has a slash followed by more
  # characters ("data/my export.json", "/Users/me/My Projects/.env.local").
  $s =~ s{((?:-c|-e|eval)\s+)?("(?:[^"\\]|\\.)*"|\x27[^\x27]*\x27)}
         { my ($pre, $q) = ($1 // "", $2);
           ($pre ne "" || $q !~ /\s/ || substr($q, 1) =~ m{^\S*/\S}) ? "$pre$q" : "\"\"" }ge;
  print $s;
')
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
