-- ADR 0028: approval cards for AI pushes to the default branch and deploys, and per-table deploy hooks.
CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL REFERENCES tables(id),
  kind TEXT NOT NULL,              -- push | deploy
  owner_id TEXT NOT NULL REFERENCES users(id),
  run_id TEXT,
  branch TEXT,
  state TEXT NOT NULL,             -- pending | declined | running | done | failed
  message_id TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);

-- The URL is a secret (anyone with it can redeploy): encrypted with the token key, never sent to clients.
CREATE TABLE table_deploy_hooks (
  table_id TEXT PRIMARY KEY REFERENCES tables(id),
  url_enc BLOB NOT NULL,
  insecure INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL REFERENCES users(id),
  updated_at INTEGER NOT NULL
);
