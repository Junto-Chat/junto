-- ADR 0045: a person can have several AI agents (each with its own name, avatar, provider and character).
-- Everyone's existing AI becomes their first agent and keeps the user's id, so every existing mention
-- (<@ai:id>), run, session and opt-in stays valid.
CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  avatar TEXT,
  provider TEXT NOT NULL DEFAULT 'claude',
  character TEXT,
  created_at INTEGER NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX agents_owner ON agents(owner_id);
INSERT INTO agents (id, owner_id, name, avatar, provider, character, created_at)
  SELECT id, id, ai_name, ai_avatar, 'claude', ai_character, created_at FROM users;

-- Runs, sessions and AI messages belong to an agent (their owner_id stays: the person whose helper runs it).
ALTER TABLE ai_runs ADD COLUMN agent_id TEXT;
UPDATE ai_runs SET agent_id = owner_id;
CREATE INDEX ai_runs_agent_status ON ai_runs(agent_id, status);
ALTER TABLE ai_sessions ADD COLUMN agent_id TEXT;
UPDATE ai_sessions SET agent_id = owner_id;
DROP INDEX ai_sessions_one_active;
CREATE UNIQUE INDEX ai_sessions_one_active ON ai_sessions(table_id, agent_id) WHERE status = 'active';
ALTER TABLE messages ADD COLUMN ai_agent_id TEXT;
UPDATE messages SET ai_agent_id = ai_owner_id WHERE ai_owner_id IS NOT NULL;

-- Opting in to AI conversations is per agent.
CREATE TABLE table_collab_agents (
  table_id TEXT NOT NULL REFERENCES tables(id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  PRIMARY KEY (table_id, agent_id)
);
INSERT INTO table_collab_agents (table_id, agent_id) SELECT table_id, user_id FROM table_collab_members;
DROP TABLE table_collab_members;

-- Which of your agents answers your untagged messages and whispers at a table (NULL = your first agent).
ALTER TABLE table_members ADD COLUMN main_agent_id TEXT;
