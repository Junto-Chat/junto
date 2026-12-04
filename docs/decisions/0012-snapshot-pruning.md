# 0012 — Snapshot repos, change feed, and pruning by rebuilding commits

**Status:** Accepted (2026-11-21). Also covers PLAN G17 and G18 (adopted under "go ahead", flagged to the founders).

## Context
SPEC F7: a hidden snapshot repo per room auto-commits every workspace change, feeds the chat and the helper's
"changes since your last turn", and keeps 7 days. Two gaps (PLAN): §6.2 told the AI to inspect big diffs with
`git --git-dir=…` against the snapshot repo, which lives in `/data` where the AI can never reach (G17); and a
merged change-feed message covers several snapshots while the diff endpoint showed one (G18).

## Decision
- Shadow repo per room **ID** at `/data/snapshots/<roomId>.git` (bare, `core.bare=false`, always `--work-tree` =
  guarded room root), run through `safeGit` with a trusted config. It reads the room's `.gitignore` and its own
  `info/exclude` (`node_modules/`, `.venv/`, `__pycache__/`, `*.pyc`, `.junto-tmp-*`). Git stores symlinks as links;
  the room-root guard runs before every snapshot.
- Scheduler: 1.5 s debounce after the last change, a 10 s max wait during long bursts, one snapshot at a time per
  room; `snapshotNow()` for restores and the end of AI runs.
- A silent **baseline** snapshot when the repo becomes ready; no feed message for it.
- Change feed: one `change_feed` message, merged while the room's latest message is a feed message updated < 10 s ago.
- G18: diff endpoints take `?from=<sid>`; the base is the parent of `from` (or of `sid`), or the empty tree.
- G17: when the diff is over ~150 lines, the prompt lists files and tells the AI to read them on the room server.
- **Pruning** (daily, default 7 days in `settings.snapshot_retention_days`): keep snapshots newer than the cutoff,
  re-root them on the tree of the newest older snapshot with `commit-tree` (trees reused, only commit objects new),
  update `refs/heads/snapshots`, update kept rows' SHAs and delete old rows in one transaction, then
  `reflog expire` + `gc --prune=now`. Diffs of kept snapshots stay byte-identical.

## Consequences
- Feed messages for pruned snapshots show "diff no longer available" (404).
- The helper's `/changes` reports `unavailable: 'pruned'` if its baseline was pruned, and starts fresh.
