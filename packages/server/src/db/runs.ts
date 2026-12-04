import { newId, type RunStatus } from '@junto/shared';
import type { Db } from './index';

export type RunRow = {
  /** A whisper turn (ADR 0034): every message it creates is private to this user. */
  private_to?: string | null;
  /** Part of an AI conversation (ADR 0033). */
  conversation_id?: string | null;
  id: string;
  table_id: string;
  /** Whose helper runs it (the agent's owner). */
  owner_id: string;
  /** ADR 0045: which of the owner's agents. */
  agent_id: string;
  trigger_message_id: string;
  session_id: string | null;
  status: RunStatus;
  error: string | null;
  usage: string | null;
  started_at: number | null;
  ended_at: number | null;
  created_at: number;
  reply_message_id: string | null;
  mode: 'turn' | 'handoff';
  chat_cutoff_message_id: string | null;
};

export function createRuns(db: Db, now: () => number = Date.now) {
  const insert = db.prepare(
    `INSERT INTO ai_runs (id, table_id, owner_id, agent_id, trigger_message_id, session_id, status, error, usage, started_at, ended_at, created_at, reply_message_id, mode, conversation_id, private_to)
     VALUES (@id, @table_id, COALESCE(@owner_id, (SELECT owner_id FROM agents WHERE id = @agent_id)), @agent_id, @trigger_message_id, @session_id, 'queued', NULL, NULL, NULL, NULL, @created_at, NULL, @mode, @conversation_id, @private_to)`,
  );
  const byId = db.prepare<[string], RunRow>('SELECT * FROM ai_runs WHERE id = ?');
  const latestFinished = db.prepare<
    [string],
    Pick<RunRow, 'id' | 'status' | 'private_to' | 'ended_at'> & { thread_key: string | null }
  >(
    `SELECT id, status, private_to, ended_at,
       CASE WHEN json_valid(usage) THEN json_extract(usage, '$.threadKey') END AS thread_key
     FROM ai_runs
     WHERE session_id = ? AND started_at IS NOT NULL AND ended_at IS NOT NULL
     ORDER BY ended_at DESC, id DESC LIMIT 1`,
  );
  const latestHandoff = db.prepare<
    [string, string],
    Pick<RunRow, 'id' | 'trigger_message_id' | 'chat_cutoff_message_id'>
  >(
    `SELECT id, trigger_message_id, chat_cutoff_message_id FROM ai_runs
     WHERE table_id = ? AND owner_id = ? AND mode = 'handoff' AND status = 'completed'
     ORDER BY trigger_message_id DESC LIMIT 1`,
  );
  const saveChatCutoff = db.prepare<[string, string]>(
    'UPDATE ai_runs SET chat_cutoff_message_id = ? WHERE id = ? AND chat_cutoff_message_id IS NULL',
  );
  const runningFor = db.prepare<[string], RunRow>(
    "SELECT * FROM ai_runs WHERE owner_id = ? AND status = 'running' LIMIT 1",
  );
  const runningAll = db.prepare<[string], RunRow>(
    "SELECT * FROM ai_runs WHERE owner_id = ? AND status = 'running' ORDER BY started_at, id",
  );
  // ADR 0045: one turn per agent per table; an owner's helper may run several agents at once.
  const queuedTurnAt = db.prepare<[string, string], RunRow>(
    "SELECT * FROM ai_runs WHERE agent_id = ? AND table_id = ? AND status = 'queued' AND mode = 'turn' LIMIT 1",
  );
  const pendingHandoff = db.prepare<[string, string], { id: string }>(
    "SELECT id FROM ai_runs WHERE agent_id = ? AND table_id = ? AND mode = 'handoff' AND status IN ('queued', 'running') LIMIT 1",
  );
  const runningAt = db.prepare<[string, string], RunRow>(
    "SELECT * FROM ai_runs WHERE agent_id = ? AND table_id = ? AND status = 'running' LIMIT 1",
  );
  // The oldest queued run of this owner's at a table where that agent isn't already running (ADR 0032).
  const nextStartable = db.prepare<[string], RunRow>(
    `SELECT * FROM ai_runs q WHERE q.owner_id = ? AND q.status = 'queued'
       AND NOT EXISTS (SELECT 1 FROM ai_runs r WHERE r.agent_id = q.agent_id AND r.table_id = q.table_id AND r.status = 'running')
       AND (q.mode = 'handoff' OR NOT EXISTS (
         SELECT 1 FROM ai_runs h WHERE h.agent_id = q.agent_id AND h.table_id = q.table_id
           AND h.status IN ('queued', 'running') AND h.mode = 'handoff'))
     ORDER BY q.created_at, q.id LIMIT 1`,
  );
  const runningOfAgent = db.prepare<[string], RunRow>(
    "SELECT * FROM ai_runs WHERE agent_id = ? AND status = 'running' ORDER BY started_at, id",
  );
  const queuedOfAgent = db.prepare<[string], { n: number }>(
    "SELECT COUNT(*) AS n FROM ai_runs WHERE agent_id = ? AND status = 'queued'",
  );
  const oldestQueued = db.prepare<[string], RunRow>(
    "SELECT * FROM ai_runs WHERE owner_id = ? AND status = 'queued' ORDER BY created_at, id LIMIT 1",
  );
  const queuedCount = db.prepare<[string], { n: number }>(
    "SELECT COUNT(*) AS n FROM ai_runs WHERE owner_id = ? AND status = 'queued'",
  );
  const unfinished = db.prepare<[], RunRow>(
    "SELECT * FROM ai_runs WHERE status IN ('queued', 'running')",
  );
  // ADR 0047: per-agent totals from each finished run's usage JSON.
  const usageTotals = db.prepare<
    [string, string, number],
    {
      agent_id: string;
      turns: number;
      handoffs: number;
      cost: number;
      input: number;
      output: number;
      cache_read: number;
      cache_write: number;
      unclassified_input: number;
    }
  >(
    `SELECT agent_id,
       SUM(mode = 'turn') AS turns, SUM(mode = 'handoff') AS handoffs,
       TOTAL(json_extract(usage, '$.costUsd')) AS cost,
       TOTAL(json_extract(usage, '$.inputTokens')) AS input,
       TOTAL(CASE WHEN json_extract(usage, '$.cacheReadTokens') IS NULL
                   AND json_extract(usage, '$.cacheWriteTokens') IS NULL
                  THEN json_extract(usage, '$.inputTokens') END) AS unclassified_input,
       TOTAL(json_extract(usage, '$.outputTokens')) AS output,
       TOTAL(json_extract(usage, '$.cacheReadTokens')) AS cache_read,
       TOTAL(json_extract(usage, '$.cacheWriteTokens')) AS cache_write
     FROM ai_runs
     WHERE table_id = ? AND owner_id = ? AND status = 'completed' AND ended_at >= ?
       AND usage IS NOT NULL AND json_valid(usage)
     GROUP BY agent_id`,
  );
  const start = db.prepare(
    "UPDATE ai_runs SET status = 'running', started_at = @now, session_id = @session_id, reply_message_id = @reply WHERE id = @id",
  );
  const finish = db.prepare(
    'UPDATE ai_runs SET status = @status, error = @error, usage = @usage, ended_at = @now, chat_cutoff_message_id = @chatCutoff WHERE id = @id',
  );
  return {
    /** Give the agent (its owner is looked up), or just the owner for their first agent. */
    create(r: {
      tableId: string;
      ownerId?: string;
      agentId?: string;
      triggerMessageId: string;
      sessionId?: string;
      mode?: 'turn' | 'handoff';
      conversationId?: string | null;
      privateTo?: string | null;
    }): RunRow {
      const id = newId();
      insert.run({
        id,
        table_id: r.tableId,
        owner_id: r.ownerId ?? null,
        agent_id: r.agentId ?? r.ownerId,
        trigger_message_id: r.triggerMessageId,
        session_id: r.sessionId ?? null,
        created_at: now(),
        mode: r.mode ?? 'turn',
        conversation_id: r.conversationId ?? null,
        private_to: r.privateTo ?? null,
      });
      return byId.get(id)!;
    },
    get: (id: string) => byId.get(id),
    latestFinished: (sessionId: string) => latestFinished.get(sessionId),
    latestHandoff: (tableId: string, ownerId: string) => latestHandoff.get(tableId, ownerId),
    saveChatCutoff: (id: string, cutoff: string) => saveChatCutoff.run(cutoff, id),
    runningFor: (ownerId: string) => runningFor.get(ownerId),
    runningAll: (ownerId: string) => runningAll.all(ownerId),
    /** This agent's running turn at this table (ADR 0045: per agent). */
    runningAt: (agentId: string, tableId: string) => runningAt.get(agentId, tableId),
    /** A run of this agent still waiting to start at this table (ADR 0039). */
    queuedTurnAt: (agentId: string, tableId: string) => queuedTurnAt.get(agentId, tableId),
    hasPendingHandoff: (agentId: string, tableId: string) => !!pendingHandoff.get(agentId, tableId),
    runningOfAgent: (agentId: string) => runningOfAgent.all(agentId),
    queuedOfAgent: (agentId: string) => queuedOfAgent.get(agentId)!.n,
    nextStartable: (ownerId: string) => nextStartable.get(ownerId),
    oldestQueued: (ownerId: string) => oldestQueued.get(ownerId),
    queuedCount: (ownerId: string) => queuedCount.get(ownerId)!.n,
    unfinished: () => unfinished.all(),
    usageTotals: (tableId: string, ownerId: string, since: number) =>
      usageTotals.all(tableId, ownerId, since),
    start(id: string, sessionId: string, replyMessageId: string): void {
      start.run({ id, now: now(), session_id: sessionId, reply: replyMessageId });
    },
    finish(
      id: string,
      status: RunStatus,
      error: string | null = null,
      usage: unknown = null,
      chatCutoff: string | null = null,
    ): void {
      finish.run({
        id,
        status,
        error,
        usage: usage === null ? null : JSON.stringify(usage),
        chatCutoff,
        now: now(),
      });
    },
  };
}
export type Runs = ReturnType<typeof createRuns>;
