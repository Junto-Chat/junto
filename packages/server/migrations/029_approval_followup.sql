-- ADR 0059: the script deploy an approval started, until its result is known. Cleared when it ends.
ALTER TABLE approvals ADD COLUMN setup_run_id TEXT;
