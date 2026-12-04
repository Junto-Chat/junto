-- ADR 0042 (2026-11-26): the five quick reactions offered at this table, as a JSON array. NULL = the defaults.
ALTER TABLE tables ADD COLUMN reactions TEXT;
