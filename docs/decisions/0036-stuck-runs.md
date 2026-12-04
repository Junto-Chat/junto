# 0036 — Runs can't get stuck in "running"

**Status:** Accepted (2026-11-26, from Sam's bug report)

## Context
A run could stay `running` forever: restart the helper within the grace period (`helperGraceMs`, 60 s) and press
Stop. The restarted helper didn't know the run, ignored the cancel silently, and the server waited for an answer
with no timeout; reconnecting also cleared the grace timer without checking the helper still had the run.

## Decision
1. **Helper:** a cancel for a run it doesn't have answers `ai.run.failed { error: 'cancelled' }`.
2. **Reconcile on reconnect:** the helper's hello carries `activeRunIds`. On the first hello after a (re)connect,
   the server ends every run of that owner that's `running` but not in the list ("⚠ <AI> restarted and the run was
   stopped."), then dispatches the queue. Only runs started before that connection are considered, so a periodic
   re-hello can't end a run the server started a moment ago. Helpers that don't send the list keep the old
   behaviour.
3. **Stop always stops:** if the helper hasn't confirmed a cancel within `cancelTimeoutMs` (10 s), the server ends
   the run as cancelled ("⏹ Stopped."). The timer is cleared when the run ends any other way; late helper events
   for an ended run are ignored (only `running` runs accept them).

## Consequences
- A helper restart or an unresponsive helper can no longer leave a table "thinking" indefinitely.
- A helper that's slow to stop (over 10 s) may still be running Claude briefly after the server marked the run
  cancelled; its output is discarded.
