-- ADR 0033: AIs at a table talking to each other, with planning mode, a turn limit, a cooldown and a stop.
CREATE TABLE table_collab (
  table_id TEXT PRIMARY KEY REFERENCES tables(id),
  enabled INTEGER NOT NULL DEFAULT 0,
  planning INTEGER NOT NULL DEFAULT 1,
  max_turns INTEGER NOT NULL DEFAULT 12,
  cooldown_sec INTEGER NOT NULL DEFAULT 20
);
-- Each owner opts their own AI in (it runs on their Claude plan).
CREATE TABLE table_collab_members (
  table_id TEXT NOT NULL REFERENCES tables(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY (table_id, user_id)
);
CREATE TABLE ai_conversations (
  id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL REFERENCES tables(id),
  started_by TEXT NOT NULL REFERENCES users(id),
  goal_message_id TEXT NOT NULL,
  state TEXT NOT NULL,             -- active | concluded | stopped | limit | ended | failed
  turns INTEGER NOT NULL DEFAULT 0,
  max_turns INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);
ALTER TABLE ai_runs ADD COLUMN conversation_id TEXT;
