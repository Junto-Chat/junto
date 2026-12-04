-- SPEC §5, exactly as written, plus indexes (PLAN step 2.2).
-- Never edit this file once merged: add 002_….sql instead.

CREATE TABLE users(id TEXT PRIMARY KEY, tailnet_login TEXT UNIQUE, display_name TEXT, avatar_url TEXT,
      ai_name TEXT, git_name TEXT, git_email TEXT, created_at INTEGER);

CREATE TABLE rooms(id TEXT PRIMARY KEY, slug TEXT UNIQUE, name TEXT, repo_path TEXT, remote_url TEXT,
      default_branch TEXT, retention_days INTEGER NULL, archived INTEGER DEFAULT 0,
      created_by TEXT REFERENCES users(id), created_at INTEGER);

CREATE TABLE room_members(room_id TEXT, user_id TEXT, joined_at INTEGER, last_read_message_id TEXT,
             PRIMARY KEY(room_id, user_id));

CREATE TABLE messages(id TEXT PRIMARY KEY /* ULID, sortable */, room_id TEXT, kind TEXT /* chat|ai|ai_activity|change_feed|system */,
         author_user_id TEXT NULL, ai_owner_id TEXT NULL, body TEXT, meta JSON,
         reply_to TEXT NULL, run_id TEXT NULL, created_at INTEGER, edited_at INTEGER NULL);

CREATE TABLE ai_runs(id TEXT PRIMARY KEY, room_id TEXT, owner_id TEXT, trigger_message_id TEXT,
        session_id TEXT /* our ai_sessions.id */, status TEXT /* queued|running|completed|cancelled|failed */,
        error TEXT NULL, usage JSON NULL, started_at INTEGER, ended_at INTEGER);

CREATE TABLE ai_sessions(id TEXT PRIMARY KEY, room_id TEXT, owner_id TEXT, claude_session_id TEXT,
            status TEXT /* active|archived */, last_seen_message_id TEXT,
            last_seen_snapshot_id TEXT, handoff_summary TEXT NULL,
            started_at INTEGER, ended_at INTEGER NULL);

CREATE TABLE snapshots(id TEXT PRIMARY KEY, room_id TEXT, shadow_sha TEXT, files JSON, insertions INTEGER,
          deletions INTEGER, created_at INTEGER);

CREATE TABLE settings(key TEXT PRIMARY KEY, value JSON);

CREATE TABLE github_connections(user_id TEXT PRIMARY KEY REFERENCES users(id), github_login TEXT,
                   access_token_enc BLOB, refresh_token_enc BLOB NULL, expires_at INTEGER NULL,
                   scopes TEXT, created_at INTEGER, updated_at INTEGER);

CREATE TABLE helper_status(user_id TEXT PRIMARY KEY, version TEXT, claude_ok INTEGER, claude_version TEXT,
              ssh_ok INTEGER, ssh_checked_at INTEGER, last_heartbeat INTEGER);

CREATE INDEX messages_room_id ON messages(room_id, id);
CREATE INDEX messages_room_created ON messages(room_id, created_at);
CREATE INDEX ai_runs_owner_status ON ai_runs(owner_id, status);
CREATE INDEX snapshots_room_id ON snapshots(room_id, id);
CREATE UNIQUE INDEX ai_sessions_one_active ON ai_sessions(room_id, owner_id) WHERE status = 'active';
