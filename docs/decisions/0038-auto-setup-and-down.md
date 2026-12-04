# 0038 — Setup runs by itself only when a table says so; `/down` stops its services

**Status:** Accepted (2026-11-26, from Sam)

## Context
Every workspace container start reran every table's `.junto/setup.sh` (ADR 0008), and so did creating a table
from a repo with one. With several tables in a room that starts services nobody is using. There was also no way
to stop what a setup script started short of asking an AI.

## Decision
1. **Per-table switch, off by default:** `tables.auto_setup` ("Run setup automatically" in table settings).
   Only tables with it on run setup on table creation and container start. `/setup` always works.
2. The runner can't read the DB, so the app writes the list to `/workspace/.junto-runtime/setup/auto.json`
   (`{tables: [slug]}`, archived tables excluded) at boot and whenever the switch or archiving changes. Missing
   or invalid means no table. An AI could edit the file; that only decides which setup scripts the
   workspace runs, which an AI can do anyway.
3. **`/down`** drops a `down` request into the same mailbox (reason `down`; it replaces a setup still queued for
   that table). The runner:
   - runs `.junto/teardown.sh` as dev if the repo has one (for a graceful `pg_ctl stop` and the like);
   - SIGTERMs, then after 10 s SIGKILLs, the processes whose environment has `JUNTO_TABLE=<table>`, the tag
     setup runs already set (SPEC F8);
   - closes the tmux sessions that setup created. After each setup run the runner records the tmux sessions
     created since it started, in `setup/sessions/<table>.json`.
4. Tag inheritance has a trap. When setup starts the tmux server, every later tmux session inherits its tag,
   the AIs' own included. So a process in a tmux pane is stopped only if its session is one setup created, and
   tmux servers are never killed.
5. The result is posted like a setup run ("⏹ This table's services are stopped"). `down` runs don't count as
   the table's last setup run in the host checklist.

## Consequences
Existing tables start with the switch off, so after this deploy a container restart starts nothing until
someone turns it on or types `/setup`. Services started by hand (not by setup) aren't touched by `/down`.
