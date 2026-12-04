# 0030 — Workspace tools for the AIs (MCP over SSH)

**Status:** Proposed (2026-11-24, Sid for Sam; for review by Stef before building). Brings SPEC §15 "v2 — MCP
and safer editing" forward, with a different transport.

## Context
Each AI runs in Claude Code on its owner's laptop and works on the shared workspace only through
`ssh <alias> '<command>'` (SPEC §7, guard ADR 0013). That keeps Claude logins on laptops and lets the guard
prove nothing runs locally, but everyday work is clumsy: file writes and edits go through heredocs and small
Python replace scripts, quoting trips Claude Code's own checks (ADR 0024), and there is no protection against
two AIs editing the same file (the last write silently wins).

Options considered:
- **A tmux pane holding one SSH shell** (`send-keys` / `capture-pane`): rejected. Output is scraped from a
  screen (no exit codes, ANSI codes, scrollback limits, guessing when the prompt is back), one pane serialises
  every command, the guard would have to allow local `tmux` (which can also run local commands), and every
  laptop would need tmux. Connection reuse already exists (`ControlMaster`/`ControlPersist` in the managed
  ssh config); shell state is the only gain, and `cd <repo> && …` covers it.
- **Claude Code running in the workspace:** rejected. Each person's Claude login would sit in a container where
  every AI has `sudo` and could read the others' (SPEC §9).
- **An MCP server in the workspace (SPEC §15 v2):** chosen. Claude keeps running on the laptop with its login,
  and gets structured tools that act on the workspace.

## Decision
**Transport: stdio over the existing SSH alias, not HTTP.** The helper passes Claude Code an MCP config whose
server is `ssh <alias> junto-mcp`. Claude Code starts it per session and speaks MCP over the SSH channel. No new
port, no tailnet policy change, the same Tailscale SSH identity, and `ControlMaster` keeps it cheap. (§15
proposed HTTP over the tailnet; that would need its own per-user authentication and a policy grant.)

**The server (`junto-mcp`)** is a small Node program shipped in the workspace image next to the setup runner
(`docker/workspace/bin/`), run as `dev`. Tools:

| Tool | Does | Notes |
|---|---|---|
| `read_file(path, offset?, limit?)` | text with line numbers, plus `version` | `version` = sha256 of the content; binary files refused |
| `write_file(path, content, version?)` | create or overwrite | if `version` is given and the file changed since, rejected with the current content |
| `edit_file(path, old, new, version)` | replace `old` with `new` | `old` must occur exactly once; stale `version` → rejected with current content |
| `list_dir(path)` | entries with type and size | |
| `search(pattern, path?, glob?)` | ripgrep matches with file:line | capped |
| `run_command(command, cwd?, timeout_s?)` | `bash -lc` in the workspace | returns stdout, stderr, exit code; output capped; default cwd = the table's repo; long-lived processes still go in tmux |

Relative paths resolve against the table's repo; absolute paths are allowed (the workspace is the AIs' machine
and every AI has `sudo` there, so path scoping would not be a security boundary). Outputs are capped (same
limits as the activity log) and never contain anything the AI could not already read over SSH.

**Helper and guard:**
- `claude` gets `--mcp-config <json>` for the `junto` server alongside `--strict-mcp-config` (so the user's own
  MCP servers still don't load), and `mcp__junto` in the allowed tools. Built-in file tools stay off
  (`--tools Bash`), so nothing can read or write the laptop.
- The PreToolUse guard also allows `mcp__junto__*` tools. The `ssh <alias> '…'` and broker shapes stay.
- The activity log summarises tool calls (`edited src/app.ts`, `ran: pnpm test`) as it does for SSH commands.
- If `junto-mcp` is missing (an older room server), the helper leaves it out and the AI uses SSH as today.

**AI instructions (§6.1):** "WHERE THE CODE LIVES" says to use the junto tools for reading, writing, editing,
searching and running commands, re-read a file when an edit is rejected as stale, and keep SSH for anything
the tools don't cover.

## Consequences
- File edits become exact and conflict-safe; most heredoc/quoting problems go away.
- Each AI session holds one MCP process in the workspace (over the shared SSH connection).
- Two new moving parts to keep compatible: the MCP server in the image and the helper's Claude flags (pin and
  verify `--mcp-config` against the installed CLI, as ADR 0013 did for the others).
- Out of scope here (still §15): file/folder claims, change-feed events emitted from edits, attribution.

## To verify while building
- `--mcp-config` together with `--strict-mcp-config`, `--tools Bash` and the hook on the pinned Claude Code.
- MCP over `ssh -T` with `ControlMaster`: startup time and behaviour when the connection drops mid-session.
- Activity-log summaries and the dontAsk permission flow for MCP tool calls.
