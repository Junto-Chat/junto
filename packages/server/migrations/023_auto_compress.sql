ALTER TABLE tables ADD COLUMN auto_compress_tokens INTEGER NOT NULL DEFAULT 50000;
ALTER TABLE ai_sessions ADD COLUMN context_tokens INTEGER;
ALTER TABLE ai_sessions ADD COLUMN auto_compress_attempted INTEGER NOT NULL DEFAULT 0;
