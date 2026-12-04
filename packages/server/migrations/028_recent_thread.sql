CREATE INDEX ai_runs_session_finished ON ai_runs(session_id, ended_at DESC, id DESC)
WHERE started_at IS NOT NULL AND ended_at IS NOT NULL;
