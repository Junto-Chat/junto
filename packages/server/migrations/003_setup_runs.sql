-- PLAN G12 / ADR 0008: setup-script runs, last result per room for the host checklist.
CREATE TABLE setup_runs(id TEXT PRIMARY KEY, room_id TEXT, reason TEXT, requested_by TEXT NULL,
           state TEXT, exit_code INTEGER NULL, started_at INTEGER NULL, ended_at INTEGER NULL,
           message_id TEXT NULL, created_at INTEGER);
CREATE INDEX setup_runs_room ON setup_runs(room_id, id);
