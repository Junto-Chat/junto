-- ADR 0040: a table deploys through its webhook (ADR 0028) or by running a script in the workspace.
ALTER TABLE tables ADD COLUMN deploy_mode TEXT NOT NULL DEFAULT 'hook';
ALTER TABLE tables ADD COLUMN deploy_script TEXT NOT NULL DEFAULT '.junto/deploy.sh';
-- What a runner job is about, for its chat message (e.g. "main @ 1a2b3c4").
ALTER TABLE setup_runs ADD COLUMN detail TEXT;
