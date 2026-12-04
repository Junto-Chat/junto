-- ADR 0038: whether the workspace runs this table's setup script by itself (table created, container start).
-- Off by default; /setup still runs it on request.
ALTER TABLE tables ADD COLUMN auto_setup INTEGER NOT NULL DEFAULT 0;
