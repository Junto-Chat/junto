# 0013 — Claude Code flags and the PreToolUse guard

**Status:** Accepted (2026-11-21; PLAN G21/G24, flags verified against Claude Code 2.1.330 with recorded fixtures; amended by 0024: explicit allow)

## Context
SPEC §7 restricts the AI to `ssh <alias>` commands. Verified locally (PLAN G21): OpenSSH honours options placed after
the host (`ssh alias -o ProxyCommand='…'` runs on the laptop), double-quoted remote commands expand `$(…)` locally,
unquoted heredocs expand locally, and pipes/redirects run locally. An allow rule alone is not a sandbox, and a prompt
injection hidden in a repo file could trigger any of these.

## Decision
`claude -p` with, and the reason for each:
- `--output-format stream-json --verbose --include-partial-messages`: line-by-line events, live text deltas.
- `--resume <id>` (existing session) or `--session-id <uuid>` (new: we pick the ID, confirmed by the init event).
- `--append-system-prompt <§6.1>`: recorded once per session by Claude Code, so prompt changes reach new sessions only.
- `--tools Bash`: the only built-in tool. No Read/Write/Edit/WebFetch on the laptop.
- `--allowedTools "Bash(ssh <alias> *)"`: the accepted syntax on 2.1.330 (verified).
- `--permission-mode dontAsk`: anything not pre-approved is denied; nothing can prompt in print mode.
- `--strict-mcp-config`: no MCP servers from the user's own config.
- `--settings <json>`: a `PreToolUse` hook for every tool, `"<junto>" hook pretooluse --alias <alias>`.
- The prompt on **stdin** (variadic flags can swallow a trailing positional; long prompts hit argv limits).
- cwd `~/.junto/scratch/<room-slug>` (mode 700), stable per room: Claude Code keys sessions by directory.
- **Never `--bare`**: it skips OAuth/keychain, so subscription logins wouldn't work.
- A failed `--resume` ("No conversation found", result `error_during_execution`) retries once as a new session.

The guard (`packages/helper/src/claude/guard.ts`) allows only, as the WHOLE command:
`ssh <alias> '<single-quoted pieces joined by \'>'`, optionally followed by `<<'DELIM'` … `DELIM` where no middle
line equals the delimiter. Anything else (ssh options, double quotes, `;`, `&&`, `|`, redirects, other hosts, other
tools) is denied with exit code 2 and a reason on stderr, which Claude sees ("PreToolUse:Bash hook error: …") and
corrects. The user's own Claude Code settings and hooks still load; the guard runs regardless of their allow rules.

## Consequences
- Claude occasionally retries a command in the allowed form; that's expected and visible in the activity log.
- A multi-line remote command combined with a heredoc is denied; Claude splits it.

## Amendment (2026-11-23): teach the no-escaping form
Writes and edits with quotes were often blocked: the AI wrote shell quoting the guard (rightly) refused. The guard is
unchanged, but §6.1 and the deny reason now teach `ssh <alias> 'bash -s' <<'JUNTO' … JUNTO` (a script on stdin, with
nested quoted heredocs for file content and a `python3 - <<'PY'` exact-once replace for edits). A test checks that
both taught examples pass the guard. Complements 0024 (the guard's explicit "allow", so Claude Code's own
heuristics can't silently deny an approved command). Stopgap until helper-provided file tools (SPEC v2 MCP,
brought forward if agreed).
