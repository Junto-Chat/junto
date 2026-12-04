-- ADR 0031: files and images sent in chat. Bytes live in /data/uploads/<id>; a copy for the AIs is in
-- /workspace/.junto-runtime/uploads/<table slug>/<workspace_name>.
CREATE TABLE attachments (
  id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL REFERENCES tables(id),
  uploader_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  image INTEGER NOT NULL,
  workspace_name TEXT,
  message_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX attachments_message ON attachments(message_id);
