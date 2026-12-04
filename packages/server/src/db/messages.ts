import { MessageMeta, newId, type Message, type MessageKind, type Reaction } from '@junto/shared';
import type { Db } from './index';
import { parseJsonColumn } from './json';

type MessageRow = {
  id: string;
  table_id: string;
  kind: MessageKind;
  author_user_id: string | null;
  ai_owner_id: string | null;
  /** ADR 0045: which agent (null on messages from before agents had their own ids). */
  ai_agent_id?: string | null;
  body: string;
  meta: string | null;
  reply_to: string | null;
  run_id: string | null;
  created_at: number;
  edited_at: number | null;
  private_to: string | null;
};

export type NewMessage = {
  tableId: string;
  kind: MessageKind;
  authorUserId?: string | null;
  aiOwnerId?: string | null;
  /** ADR 0045: the agent; defaults to the owner's first agent. */
  aiAgentId?: string | null;
  body: string;
  meta?: MessageMeta | null;
  replyTo?: string | null;
  runId?: string | null;
  /** A whisper (ADR 0034): only this person (and their own AI) may see it. */
  privateTo?: string | null;
};

/** A reaction as the AI context needs it (ADR 0042). */
export type ReactionRow = {
  id: string;
  message_id: string;
  user_id: string;
  emoji: string;
  created_at: number;
};

const COMPRESSION_CHAT_LINES = 100;
const ESTIMATED_LINE_WIDTH = 80;

export function createMessages(db: Db, now: () => number = Date.now) {
  const insert = db.prepare(
    `INSERT INTO messages (id, table_id, kind, author_user_id, ai_owner_id, ai_agent_id, body, meta, reply_to, run_id, created_at, edited_at, private_to)
     VALUES (@id, @table_id, @kind, @author_user_id, @ai_owner_id, @ai_agent_id, @body, @meta, @reply_to, @run_id, @created_at, NULL, @private_to)`,
  );
  const byId = db.prepare<[string], MessageRow>('SELECT * FROM messages WHERE id = ?');
  // Compare IDs, never times: ULIDs sort by creation and retention may delete rows (PLAN 2.6).
  const page = db.prepare<[{ tableId: string; before: string | null; limit: number }], MessageRow>(
    `SELECT * FROM messages WHERE table_id = @tableId AND private_to IS NULL AND (@before IS NULL OR id < @before)
     ORDER BY id DESC LIMIT @limit`,
  );
  const chatBeforeCompression = db.prepare<[string, string, number], { id: string; body: string }>(
    'SELECT id, body FROM messages WHERE table_id = ? AND private_to IS NULL AND id < ? ORDER BY id DESC LIMIT ?',
  );
  const pageFrom = db.prepare<[string, string, number], MessageRow>(
    'SELECT * FROM messages WHERE table_id = ? AND private_to IS NULL AND id >= ? ORDER BY id DESC LIMIT ?',
  );
  const publicBefore = db.prepare<[string, string], { found: number }>(
    'SELECT 1 AS found FROM messages WHERE table_id = ? AND private_to IS NULL AND id < ? LIMIT 1',
  );
  // One person's whispers at a table (ADR 0034).
  const whispers = db.prepare<
    [{ tableId: string; userId: string; before: string | null; limit: number }],
    MessageRow
  >(
    `SELECT * FROM messages WHERE table_id = @tableId AND private_to = @userId AND (@before IS NULL OR id < @before)
     ORDER BY id DESC LIMIT @limit`,
  );
  const prune = db.prepare('DELETE FROM messages WHERE table_id = ? AND created_at < ?');
  // What an AI may see: public messages, plus its own owner's whispers (never anyone else's).
  const after = db.prepare<[string, string, string, number], MessageRow>(
    'SELECT * FROM messages WHERE table_id = ? AND id > ? AND (private_to IS NULL OR private_to = ?) ORDER BY id ASC LIMIT ?',
  );
  // A bounded tail for a fresh provider thread. Logs and handoff replies have their own views.
  const recentContext = db.prepare<
    [
      {
        tableId: string;
        before: string;
        after: string | null;
        exclude: string;
        viewerId: string | null;
        limit: number;
      },
    ],
    MessageRow
  >(
    `SELECT m.* FROM messages m
     WHERE m.table_id = @tableId AND m.id < @before AND m.id != @exclude
       AND (@after IS NULL OR m.id > @after) AND (m.private_to IS NULL OR m.private_to = @viewerId)
       AND m.kind IN ('chat', 'ai', 'system') AND m.body != ''
       AND CASE WHEN json_valid(m.meta) THEN
         json_extract(m.meta, '$.ai.workLog') IS NULL AND json_extract(m.meta, '$.ai.streaming') IS NOT 1
         AND json_extract(m.meta, '$.handoff') IS NULL
       ELSE 1 END
       AND NOT EXISTS (SELECT 1 FROM ai_runs r WHERE r.id = m.run_id AND r.mode = 'handoff')
     ORDER BY m.id DESC LIMIT @limit`,
  );
  // ADR 0042: reactions, oldest first so the chips keep the order they were first used in.
  const reactionsFor = db.prepare<[string], { message_id: string; emoji: string; user_id: string }>(
    `SELECT message_id, emoji, user_id FROM message_reactions
     WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid`,
  );
  const addReaction = db.prepare(
    `INSERT OR IGNORE INTO message_reactions (id, message_id, table_id, user_id, emoji, created_at)
     VALUES (@id, @message_id, @table_id, @user_id, @emoji, @created_at)`,
  );
  const removeReaction = db.prepare(
    'DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?',
  );
  const reactionKinds = db.prepare<[string], { n: number }>(
    'SELECT COUNT(DISTINCT emoji) AS n FROM message_reactions WHERE message_id = ?',
  );
  const reactionsSince = db.prepare<[string, number], ReactionRow>(
    `SELECT id, message_id, user_id, emoji, created_at FROM message_reactions
     WHERE table_id = ? AND created_at >= ? ORDER BY created_at, rowid LIMIT 100`,
  );
  /** Attach reactions to messages (one query per batch). */
  const hydrate = (msgs: Message[]): Message[] => {
    if (msgs.length === 0) return msgs;
    const by = new Map<string, Reaction[]>();
    for (const r of reactionsFor.all(JSON.stringify(msgs.map((m) => m.id)))) {
      const list = by.get(r.message_id) ?? [];
      const entry = list.find((x) => x.emoji === r.emoji);
      if (entry) entry.userIds.push(r.user_id);
      else list.push({ emoji: r.emoji, userIds: [r.user_id] });
      by.set(r.message_id, list);
    }
    return msgs.map((m) => (by.has(m.id) ? { ...m, reactions: by.get(m.id)! } : m));
  };
  const one = (row: MessageRow | undefined) => (row ? hydrate([toMessage(row)])[0] : undefined);
  const setContent = db.prepare(
    'UPDATE messages SET body = @body, meta = @meta, edited_at = COALESCE(@editedAt, edited_at) WHERE id = @id',
  );

  return {
    create(m: NewMessage): Message {
      const row: MessageRow = {
        id: newId(),
        table_id: m.tableId,
        kind: m.kind,
        author_user_id: m.authorUserId ?? null,
        ai_owner_id: m.aiOwnerId ?? null,
        ai_agent_id: m.aiAgentId ?? m.aiOwnerId ?? null,
        body: m.body,
        meta: m.meta ? JSON.stringify(m.meta) : null,
        reply_to: m.replyTo ?? null,
        run_id: m.runId ?? null,
        created_at: now(),
        edited_at: null,
        private_to: m.privateTo ?? null,
      };
      insert.run(row);
      return toMessage(row);
    },
    get: (id: string): Message | undefined => one(byId.get(id)),
    /** Keep whole public messages, including the newest even if it exceeds the budget. */
    compressionChatCutoff(tableId: string, triggerId: string): string {
      let cutoff = triggerId;
      let lines = 0;
      // Every message takes at least two lines (author and body).
      const recent = chatBeforeCompression.iterate(tableId, triggerId, COMPRESSION_CHAT_LINES / 2);
      for (const { id, body } of recent) {
        let height = 1;
        for (const line of body.split(/\r?\n/)) {
          height += Math.max(1, Math.ceil(line.length / ESTIMATED_LINE_WIDTH));
        }
        if (lines > 0 && lines + height > COMPRESSION_CHAT_LINES) break;
        cutoff = id;
        lines += height;
        if (lines >= COMPRESSION_CHAT_LINES) break;
      }
      return cutoff;
    },
    /** One page, oldest → newest, plus whether older messages exist. */
    page(tableId: string, before: string | undefined, limit: number, from?: string) {
      const rows = from
        ? pageFrom.all(tableId, from, limit + 1)
        : page.all({ tableId, before: before ?? null, limit: limit + 1 });
      const hasMore = rows.length > limit || (!!from && !!publicBefore.get(tableId, from));
      return { messages: hydrate(rows.slice(0, limit).reverse().map(toMessage)), hasMore };
    },
    pruneOlderThan: (tableId: string, cutoff: number) => prune.run(tableId, cutoff).changes,
    /** Messages after an id, oldest first (the helper's "since your last turn"), as `viewerId`'s AI sees them. */
    after: (tableId: string, afterId: string, limit: number, viewerId: string) =>
      after.all(tableId, afterId, viewerId, limit).map(toMessage),
    recentContext: (opts: Parameters<typeof recentContext.all>[0]) =>
      recentContext.all(opts).reverse().map(toMessage),
    /** One page of a person's whispers at a table, oldest → newest (ADR 0034). */
    whispers(tableId: string, userId: string, before: string | undefined, limit: number) {
      const rows = whispers.all({ tableId, userId, before: before ?? null, limit: limit + 1 });
      return {
        messages: hydrate(rows.slice(0, limit).reverse().map(toMessage)),
        hasMore: rows.length > limit,
      };
    },
    /** Replace body and meta (system messages that track progress; not a human edit). */
    setContent(
      id: string,
      body: string,
      meta: MessageMeta | null,
      editedAt: number | null = null,
    ): Message | undefined {
      setContent.run({ id, body, meta: meta ? JSON.stringify(meta) : null, editedAt });
      return one(byId.get(id));
    },
    /**
     * Add or remove one person's reaction (ADR 0042). Returns false when adding would exceed
     * MAX kinds of emoji on the message.
     */
    setReaction(m: Message, userId: string, emoji: string, on: boolean, maxKinds: number): boolean {
      if (!on) {
        removeReaction.run(m.id, userId, emoji);
        return true;
      }
      return db.transaction(() => {
        const known = m.reactions?.some((r) => r.emoji === emoji) ?? false;
        if (!known && reactionKinds.get(m.id)!.n >= maxKinds) return false;
        addReaction.run({
          id: newId(),
          message_id: m.id,
          table_id: m.tableId,
          user_id: userId,
          emoji,
          created_at: now(),
        });
        return true;
      })();
    },
    /** Reactions at a table since a time, oldest first (for an AI's next turn). */
    reactionsSince: (tableId: string, since: number) => reactionsSince.all(tableId, since),
  };
}
export type Messages = ReturnType<typeof createMessages>;

function toMessage(r: MessageRow): Message {
  return {
    id: r.id,
    tableId: r.table_id,
    kind: r.kind,
    authorUserId: r.author_user_id,
    aiOwnerId: r.ai_owner_id,
    aiAgentId: r.ai_agent_id ?? r.ai_owner_id,
    body: r.body,
    meta: parseJsonColumn(MessageMeta, r.meta),
    replyTo: r.reply_to,
    runId: r.run_id,
    createdAt: r.created_at,
    editedAt: r.edited_at,
    ...(r.private_to ? { privateTo: r.private_to } : {}),
  };
}
