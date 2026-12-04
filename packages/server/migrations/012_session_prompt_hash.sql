-- ADR 0035: which version of the AI instructions (§6.1) a Claude session started with, so the helper can
-- start a fresh session (with a handoff summary) when they change. NULL = started before this existed.
ALTER TABLE ai_sessions ADD COLUMN prompt_hash TEXT;
