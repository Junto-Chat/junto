-- PLAN G12 / ADR 0014: FIFO order (started_at is only set when a run starts), the reply message the
-- run streams into, and the run mode (handoff arrives in M8).
ALTER TABLE ai_runs ADD COLUMN created_at INTEGER;
ALTER TABLE ai_runs ADD COLUMN reply_message_id TEXT;
ALTER TABLE ai_runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'turn';
CREATE INDEX ai_runs_owner_created ON ai_runs(owner_id, status, created_at);
