import { newId } from '@junto/shared';
import type { Db } from './index';

export type SessionRow = {
  id: string;
  table_id: string;
  owner_id: string;
  /** ADR 0045: sessions are per agent (an owner's first agent has the owner's id). */
  agent_id: string;
  claude_session_id: string | null;
  context_tokens: number | null;
  auto_compress_attempted: number;
  status: 'active' | 'archived';
  last_seen_message_id: string | null;
  last_seen_snapshot_id: string | null;
  handoff_summary: string | null;
  context_after_message_id: string | null;
  context_handoff: string | null;
  context_handoff_private: number;
  prompt_hash?: string | null;
  started_at: number;
  ended_at: number | null;
};

/** One active session per (table, agent) (SPEC §6.3, ADR 0045; a unique index enforces it). */
export function createSessions(db: Db, now: () => number = Date.now) {
  const active = db.prepare<[string, string], SessionRow>(
    "SELECT * FROM ai_sessions WHERE table_id = ? AND agent_id = ? AND status = 'active'",
  );
  const byId = db.prepare<[string], SessionRow>('SELECT * FROM ai_sessions WHERE id = ?');
  const insert = db.prepare(
    `INSERT INTO ai_sessions (id, table_id, owner_id, agent_id, claude_session_id, status, last_seen_message_id, last_seen_snapshot_id, handoff_summary, started_at, ended_at)
     VALUES (@id, @table_id, (SELECT owner_id FROM agents WHERE id = @agent_id), @agent_id, NULL, 'active', NULL, NULL, NULL, @now, NULL)`,
  );
  const setContext = db.prepare(
    'UPDATE ai_sessions SET context_after_message_id = ?, context_handoff = ?, context_handoff_private = ? WHERE id = ?',
  );
  // `/new` (ADR 0037): a session that starts with no earlier context, so it has "seen" everything so far.
  const insertSeen = db.prepare(
    `INSERT INTO ai_sessions (id, table_id, owner_id, agent_id, claude_session_id, status, last_seen_message_id, last_seen_snapshot_id, handoff_summary, started_at, ended_at)
     VALUES (@id, @table_id, (SELECT owner_id FROM agents WHERE id = @agent_id), @agent_id, NULL, 'active', @msg, @snap, NULL, @now, NULL)`,
  );
  const lastArchived = db.prepare<[string, string], SessionRow>(
    "SELECT * FROM ai_sessions WHERE table_id = ? AND agent_id = ? AND status = 'archived' ORDER BY ended_at DESC LIMIT 1",
  );
  const setClaude = db.prepare(
    `UPDATE ai_sessions SET claude_session_id = @claude, prompt_hash = COALESCE(@hash, prompt_hash),
       context_tokens = CASE WHEN claude_session_id = @claude THEN context_tokens END,
       auto_compress_attempted = CASE WHEN claude_session_id = @claude THEN auto_compress_attempted ELSE 0 END
     WHERE id = @id`,
  );
  const list = db.prepare<[string, string], SessionRow>(
    'SELECT * FROM ai_sessions WHERE table_id = ? AND owner_id = ? ORDER BY started_at DESC, id DESC',
  );
  const archive = db.prepare(
    "UPDATE ai_sessions SET status = 'archived', ended_at = @now, handoff_summary = COALESCE(@summary, handoff_summary) WHERE id = @id",
  );
  const activate = db.prepare(
    "UPDATE ai_sessions SET status = 'active', ended_at = NULL WHERE id = ?",
  );
  const seen = db.prepare(
    `UPDATE ai_sessions SET claude_session_id = @claude, last_seen_message_id = @msg, last_seen_snapshot_id = @snap,
       context_tokens = COALESCE(@tokens, CASE WHEN claude_session_id = @claude THEN context_tokens END),
       auto_compress_attempted = CASE WHEN @tokens IS NULL AND claude_session_id = @claude THEN auto_compress_attempted ELSE 0 END
     WHERE id = @id`,
  );
  const startHandoff = db.prepare(
    `UPDATE ai_sessions SET auto_compress_attempted = 1
     WHERE id = ? AND status = 'active' AND claude_session_id IS NOT NULL`,
  );
  return {
    activeOrCreate(tableId: string, agentId: string): SessionRow {
      return db.transaction(() => {
        const existing = active.get(tableId, agentId);
        if (existing) return existing;
        const id = newId();
        insert.run({ id, table_id: tableId, agent_id: agentId, now: now() });
        return byId.get(id)!;
      })();
    },
    get: (id: string) => byId.get(id),
    getActive: (tableId: string, agentId: string) => active.get(tableId, agentId),
    lastArchived: (tableId: string, agentId: string) => lastArchived.get(tableId, agentId),
    setClaudeSession: (id: string, claudeSessionId: string, promptHash?: string) =>
      void setClaude.run({ id, claude: claudeSessionId, hash: promptHash ?? null }),
    startHandoff: (id: string) => startHandoff.run(id).changes > 0,
    list: (tableId: string, ownerId: string) => list.all(tableId, ownerId),
    /** Archive the active session (with a handoff summary) and start a fresh one, atomically. */
    handOff(
      id: string,
      summary: string | null,
      tableId: string,
      agentId: string,
      privateTo: string | null = null,
    ): SessionRow {
      return db.transaction(() => {
        archive.run({ id, summary, now: now() });
        const nid = newId();
        insert.run({ id: nid, table_id: tableId, agent_id: agentId, now: now() });
        const previous = byId.get(id);
        setContext.run(
          previous?.last_seen_message_id ?? previous?.context_after_message_id ?? null,
          summary,
          privateTo ? 1 : 0,
          nid,
        );
        return byId.get(nid)!;
      })();
    },
    /**
     * `/new` (ADR 0037): archive the active session (if any) and start one with no earlier context: it
     * counts as having seen everything up to `messageId` and snapshot `snapshotId`.
     */
    startFresh(
      tableId: string,
      agentId: string,
      messageId: string,
      snapshotId: string | null,
    ): SessionRow {
      return db.transaction(() => {
        const cur = active.get(tableId, agentId);
        if (cur) archive.run({ id: cur.id, summary: null, now: now() });
        const id = newId();
        insertSeen.run({
          id,
          table_id: tableId,
          agent_id: agentId,
          msg: messageId,
          snap: snapshotId,
          now: now(),
        });
        setContext.run(messageId, null, 1, id);
        return byId.get(id)!;
      })();
    },
    /** Make an archived session active again (archiving whatever is active now). */
    resume(sessionId: string, tableId: string): void {
      db.transaction(() => {
        const agentId = byId.get(sessionId)?.agent_id;
        if (!agentId) return;
        const cur = active.get(tableId, agentId);
        if (cur && cur.id !== sessionId) archive.run({ id: cur.id, summary: null, now: now() });
        activate.run(sessionId);
      })();
    },
    markSeen(
      id: string,
      claudeSessionId: string,
      messageId: string,
      snapshotId: string | null,
      contextTokens?: number,
    ): void {
      seen.run({
        id,
        claude: claudeSessionId,
        msg: messageId,
        snap: snapshotId,
        tokens: contextTokens ?? null,
      });
    },
  };
}
export type Sessions = ReturnType<typeof createSessions>;
