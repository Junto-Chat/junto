-- ADR 0034: whispers, private messages between a person and their own AI at a table.
-- A private message is visible only to private_to (and that person's AI); never to anyone else or their AIs.
ALTER TABLE messages ADD COLUMN private_to TEXT;
ALTER TABLE ai_runs ADD COLUMN private_to TEXT;
CREATE INDEX messages_private ON messages(table_id, private_to);
