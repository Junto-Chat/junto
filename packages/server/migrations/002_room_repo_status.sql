-- PLAN G12 / SPEC §5: clone progress per room.
ALTER TABLE rooms ADD COLUMN repo_status TEXT NOT NULL DEFAULT 'ready';
