# 0032 — An AI works at several tables at once

**Status:** Accepted (2026-11-24, requested by Sam). Replaces "one run at a time per owner, across all tables"
(SPEC F4, PLAN G22).

## Context
Each AI already keeps one Claude Code session per table (its own memory and scratch folder), but the helper ran
one Claude process at a time and the server queued everything else, so a tag at one table waited for work at
another. Tables are separate repos, so their turns don't step on each other's files.

## Decision
- **Server:** at most one running turn per owner **per table**, and up to the owner's helper limit across tables.
  When a slot frees, the oldest queued turn at a table that isn't busy starts. The limit comes from the helper's
  hello (`maxParallel`, 1–8); a helper that doesn't send it (older versions) gets 1, so nothing changes for it.
- **Helper:** runs up to `maxParallel` Claude processes, set in `~/.junto/config.json` (default 3). More parallel
  turns use the owner's Claude plan faster; that's the owner's call.
- **Which turn is asking:** the helper sets `JUNTO_RUN_ID` for each Claude process; `junto git` / `junto deploy`
  send it. With several turns running and no run id (an older CLI), the server refuses rather than guess.
- **Status:** `ai.status` and presence list every table the AI is busy at (`tableIds` / `aiTableIds`, next to the
  old single `tableId`), and the sidebar shows the AI next to each of them. The thinking/running word is the AI's
  overall state, not per table.
- Resuming an older session is blocked only while the AI runs at *that* table; losing the helper fails all its
  running turns after the grace period.

## Consequences
- Several AIs' turns share the workspace's CPU and memory, its tmux sessions and ports.
- Per-table thinking/running is a possible follow-up if the shared word is confusing.
