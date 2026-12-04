-- ADR 0027: a junto Room (the room server) has Tables (each a conversation + repo), not rooms.
-- Data is unchanged; only names. Index names from earlier migrations keep their old names.
ALTER TABLE rooms RENAME TO tables;
ALTER TABLE room_members RENAME TO table_members;
ALTER TABLE table_members RENAME COLUMN room_id TO table_id;
ALTER TABLE messages RENAME COLUMN room_id TO table_id;
ALTER TABLE ai_runs RENAME COLUMN room_id TO table_id;
ALTER TABLE ai_sessions RENAME COLUMN room_id TO table_id;
ALTER TABLE snapshots RENAME COLUMN room_id TO table_id;
ALTER TABLE setup_runs RENAME COLUMN room_id TO table_id;
