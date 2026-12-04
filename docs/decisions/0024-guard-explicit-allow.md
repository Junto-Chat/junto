# 0024 — The PreToolUse guard returns an explicit "allow"

**Status:** Accepted (2026-11-23). Amends 0013.

## Context
Under 0013 the guard exited 0 for an allowed command and left the decision to Claude Code's permission system
(`--allowedTools "Bash(ssh <alias> *)"` + `--permission-mode dontAsk`). Claude Code also runs its own Bash safety
heuristics on top of allow rules. Seen in a real room (2026-11-23): a guard-approved command whose single-quoted remote
part contained a newline followed by a `#` comment line (typical when writing a script through `cat > f <<"EOF"`
inside the quotes) was classed as "ask", which dontAsk turns into a denial with a generic "don't ask mode" message.
The guard's teaching reason never reached Claude, so it gave up instead of retrying in another form.

## Decision
When `checkToolUse` allows a call, the hook prints
`{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow",…}}` and exits 0. Denials are
unchanged (exit 2, reason on stderr).

This is safe because the guard, not the allow rule, is the boundary (0013): it accepts only `ssh <alias>` plus ONE
single-quoted argument (and an optional quoted-delimiter heredoc), so nothing in the command is expanded or run
locally whatever it contains. Claude Code's heuristics exist to stop prefix allow rules being fooled; the guard
matches the whole command and can't be. Deny rules in the user's own settings still apply.

## Consequences
- Remote commands with comment lines, nested quotes, `$(…)` etc. inside the single quotes no longer get silently denied.
- Takes effect where the helper binary is rebuilt: fresh installs from a room server whose app image includes this
  change, and existing members after updating their `junto` binary.
- To confirm on each new pinned Claude Code version: a command like `ssh <alias> 'echo a` / `# x'` runs.
