import {
  makeEvent,
  newId,
  type ConversationState,
  type Message,
  type MessageMeta,
  type RunConversation,
  type TableCollab,
  type UpdateTableCollab,
} from '@junto/shared';
import type { RunRow } from '../db/runs';
import { HttpError, notFound } from '../http-errors';
import type { Services } from '../services';
import { postSystem } from '../tables/repo-service';

/**
 * AI conversations at a table (ADR 0033). When a table turns them on, a human tagging AIs starts one; an
 * AI's reply that tags another opted-in AI hands it the next turn after the cooldown, one AI at a time.
 * It ends when an AI writes a CONCLUSION line, at the turn limit, when someone presses Stop, when a human
 * tags an AI again (a new instruction takes over), when nobody is handed the next turn, or when a turn fails.
 */
type Settings = { enabled: boolean; planning: boolean; maxTurns: number; cooldownSec: number };
type ConvRow = {
  id: string;
  table_id: string;
  started_by: string;
  goal_message_id: string;
  state: ConversationState['state'];
  turns: number;
  max_turns: number;
  created_at: number;
  ended_at: number | null;
};

const DEFAULTS: Settings = { enabled: false, planning: true, maxTurns: 40, cooldownSec: 3 };

/** "CONCLUSION: …" on its own line (bold allowed) ends the conversation; the rest of the line is the summary. */
export function conclusionOf(text: string): string | null {
  const m = /^[ \t>*_]*conclusion[*_]*[ \t]*[:\u2014-]+[*_]*[ \t]*/im.exec(text);
  if (!m) return null;
  return (
    text
      .slice(m.index + m[0].length)
      .trim()
      .slice(0, 1000) || '(no summary)'
  );
}

/** The first other AI a reply hands over to: `<@ai:id>` tokens or "@Name", in order of appearance. */
export function nextAiIn(
  text: string,
  candidates: { ownerId: string; aiName: string }[],
  selfId: string,
): string | null {
  let best: { at: number; length: number; id: string } | null = null;
  for (const c of candidates) {
    if (c.ownerId === selfId) continue;
    // Whole names only: "@Sid" isn't in "@Sidney" or "me@sid.dev".
    // AIs often write a curly apostrophe: "@Stef’s Claude" is "@Stef's Claude".
    const name = c.aiName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]");
    const m = new RegExp(
      `<@ai:${c.ownerId}>|(?<![\\p{L}\\p{N}_])@${name}(?![\\p{L}\\p{N}_])`,
      'iu',
    ).exec(text);
    if (!m) continue;
    const length = m[0].length;
    // At the same spot the longer name wins ("@Sid Two" over "@Sid").
    if (!best || m.index < best.at || (m.index === best.at && length > best.length))
      best = { at: m.index, length, id: c.ownerId };
  }
  return best?.id ?? null;
}

export interface Conversations {
  settings(tableId: string): Settings;
  view(tableId: string, userId: string): TableCollab;
  update(tableId: string, patch: UpdateTableCollab): void;
  setOptIn(tableId: string, userId: string, on: boolean): void;
  isMember(tableId: string, userId: string): boolean;
  active(tableId: string): ConversationState | null;
  /** A human tagged AIs: start a conversation (ending one in progress). Returns its id, or null if off. */
  onHumanTag(tableId: string, authorId: string, messageId: string): string | null;
  /** A turn finished with this final reply: hand over, or start a conversation from a plain turn (ADR 0056). */
  onTurnCompleted(run: RunRow, text: string, replyMessageId: string): void;
  onTurnFailed(run: RunRow): void;
  stop(tableId: string, userId: string): void;
  /** "Let them build" on a conclusion posted while planning mode was on (ADR 0033). */
  build(tableId: string, messageId: string): void;
  contextFor(run: RunRow): RunConversation | null;
  /** The AIs this plain turn can start a conversation with by tagging one (ADR 0056). */
  canStartWith(run: RunRow): string[];
  recoverAfterRestart(): void;
}

export function createConversations(svc: Services): Conversations {
  const db = svc.db;
  const getSettings = db.prepare<
    [string],
    { enabled: number; planning: number; max_turns: number; cooldown_sec: number }
  >('SELECT enabled, planning, max_turns, cooldown_sec FROM table_collab WHERE table_id = ?');
  const upsertSettings = db.prepare(
    `INSERT INTO table_collab (table_id, enabled, planning, max_turns, cooldown_sec)
     VALUES (@table_id, @enabled, @planning, @max_turns, @cooldown_sec)
     ON CONFLICT(table_id) DO UPDATE SET enabled = excluded.enabled, planning = excluded.planning,
       max_turns = excluded.max_turns, cooldown_sec = excluded.cooldown_sec`,
  );
  // ADR 0045: opting in is per agent (an owner's first agent has the owner's id).
  const members = db.prepare<[string], { user_id: string }>(
    'SELECT agent_id AS user_id FROM table_collab_agents WHERE table_id = ? ORDER BY agent_id',
  );
  const addMember = db.prepare(
    'INSERT OR IGNORE INTO table_collab_agents (table_id, agent_id) VALUES (?, ?)',
  );
  const removeMember = db.prepare(
    'DELETE FROM table_collab_agents WHERE table_id = ? AND agent_id = ?',
  );
  const activeRow = db.prepare<[string], ConvRow>(
    "SELECT * FROM ai_conversations WHERE table_id = ? AND state = 'active' LIMIT 1",
  );
  const byId = db.prepare<[string], ConvRow>('SELECT * FROM ai_conversations WHERE id = ?');
  const insert = db.prepare(
    `INSERT INTO ai_conversations (id, table_id, started_by, goal_message_id, state, turns, max_turns, created_at, ended_at)
     VALUES (@id, @table_id, @started_by, @goal_message_id, 'active', 0, @max_turns, @created_at, NULL)`,
  );
  const end = db.prepare(
    "UPDATE ai_conversations SET state = @state, ended_at = @now WHERE id = @id AND state = 'active'",
  );
  const bumpTurns = db.prepare('UPDATE ai_conversations SET turns = turns + 1 WHERE id = ?');
  const allActive = db.prepare<[], ConvRow>(
    "SELECT * FROM ai_conversations WHERE state = 'active'",
  );
  // The AIs that took a turn in a conversation, for its build phase.
  const tookPart = db.prepare<[string], { owner_id: string }>(
    "SELECT DISTINCT agent_id AS owner_id FROM ai_runs WHERE conversation_id = ? AND status = 'completed'",
  );
  const joinConversation = db.prepare('UPDATE ai_runs SET conversation_id = ? WHERE id = ?');
  const queuedOf = db.prepare<[string], RunRow>(
    "SELECT * FROM ai_runs WHERE conversation_id = ? AND status IN ('queued', 'running')",
  );

  /** The next turn waits for the cooldown; Stop and new instructions cancel it. */
  const timers = new Map<string, NodeJS.Timeout>();

  const settings = (tableId: string): Settings => {
    const r = getSettings.get(tableId);
    return r
      ? {
          enabled: r.enabled === 1,
          planning: r.planning === 1,
          maxTurns: r.max_turns,
          cooldownSec: r.cooldown_sec,
        }
      : { ...DEFAULTS };
  };
  const toState = (c: ConvRow): ConversationState => ({
    id: c.id,
    state: c.state,
    turns: c.turns,
    maxTurns: c.max_turns,
    planning: settings(c.table_id).planning,
    members: members.all(c.table_id).map((m) => m.user_id),
  });
  const broadcast = (tableId: string) => {
    const c = activeRow.get(tableId);
    svc.hub.broadcast(
      makeEvent('conversation.updated', { tableId, conversation: c ? toState(c) : null }, tableId),
    );
  };
  const isMember = (tableId: string, userId: string) =>
    members.all(tableId).some((m) => m.user_id === userId);
  const aiName = (id: string) => svc.agents.get(id)?.name ?? svc.users.get(id)?.ai_name ?? 'AI';
  const ownerOf = (agentId: string) => svc.agents.get(agentId)?.owner_id ?? agentId;

  function finish(
    c: ConvRow,
    state: Exclude<ConversationState['state'], 'active'>,
    note: string | null,
    meta: MessageMeta | null = null,
  ): Message | null {
    if (end.run({ id: c.id, state, now: svc.now() }).changes !== 1) return null;
    clearTimeout(timers.get(c.id));
    timers.delete(c.id);
    // Turns still waiting don't start once the conversation is over.
    for (const r of queuedOf.all(c.id)) {
      if (r.status === 'queued') svc.runs.finish(r.id, 'cancelled', 'conversation ended');
    }
    const message = note ? postSystem(svc, c.table_id, note, meta) : null;
    broadcast(c.table_id);
    return message;
  }

  /** The build phase: one turn each, in parallel, with the conclusion as the goal. */
  function startBuild(tableId: string, messageId: string, owners: string[]): void {
    for (const agentId of owners) {
      svc.runs.create({ tableId, agentId, triggerMessageId: messageId });
      svc.ai.dispatch(ownerOf(agentId));
    }
  }

  /** A plain turn its own owner asked for in the table: the only kind that may start a conversation. */
  const ownersPlainTurn = (run: RunRow): boolean => {
    if (run.conversation_id || run.private_to || run.mode !== 'turn') return false;
    const trigger = svc.messages.get(run.trigger_message_id);
    return trigger?.kind === 'chat' && trigger.authorUserId === run.owner_id;
  };

  /**
   * ADR 0056: a plain turn's reply tags another AI. Start a conversation with this reply as turn 1, or say
   * why that AI won't answer. Returns the conversation's id if one started.
   */
  function startFromReply(run: RunRow, text: string): string | null {
    if (!ownersPlainTurn(run) || conclusionOf(text) !== null) return null;
    const tableId = run.table_id;
    const asCandidate = (id: string) => ({ ownerId: id, aiName: aiName(id) });
    const joined = members.all(tableId).map((m) => asCandidate(m.user_id));
    const everyone = svc.agents.list().map((a) => asCandidate(a.id));
    const next = nextAiIn(text, joined, run.agent_id) ?? nextAiIn(text, everyone, run.agent_id);
    if (!next) return null;
    const from = aiName(run.agent_id);
    const to = aiName(next);
    const where = 'Table settings → AI conversations';
    let why: string | null = null;
    if (!settings(tableId).enabled)
      why = `AI conversations are off at this table. The host can turn them on in ${where}.`;
    else if (activeRow.get(tableId)) why = 'another AI conversation is already running here.';
    else {
      const out = [run.agent_id, next].filter((id) => !isMember(tableId, id)).map(aiName);
      if (out.length > 0)
        why = `${out.join(' and ')} ${out.length === 1 ? "hasn't" : "haven't"} opted in. Each person opts their own AI in under ${where}.`;
    }
    if (why) {
      postSystem(svc, tableId, `${from} tagged ${to}, but ${to} won't answer: ${why}`);
      return null;
    }
    const id = api.onHumanTag(tableId, run.owner_id, run.trigger_message_id);
    if (id) joinConversation.run(id, run.id);
    return id;
  }

  const api: Conversations = {
    settings,
    isMember,
    view(tableId, userId) {
      const s = settings(tableId);
      const c = activeRow.get(tableId);
      return {
        ...s,
        optedIn: isMember(tableId, userId),
        members: members.all(tableId).map((m) => m.user_id),
        active: c ? toState(c) : null,
      };
    },
    update(tableId, patch) {
      const s = {
        ...settings(tableId),
        ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
      };
      upsertSettings.run({
        table_id: tableId,
        enabled: s.enabled ? 1 : 0,
        planning: s.planning ? 1 : 0,
        max_turns: s.maxTurns,
        cooldown_sec: s.cooldownSec,
      });
      const c = activeRow.get(tableId);
      if (c && !s.enabled) finish(c, 'stopped', 'AI conversations were turned off for this table.');
      else broadcast(tableId);
    },
    setOptIn(tableId, userId, on) {
      if (on) addMember.run(tableId, userId);
      else removeMember.run(tableId, userId);
      broadcast(tableId);
    },
    active(tableId) {
      const c = activeRow.get(tableId);
      return c ? toState(c) : null;
    },
    onHumanTag(tableId, authorId, messageId) {
      const s = settings(tableId);
      if (!s.enabled) return null;
      const old = activeRow.get(tableId);
      if (old) finish(old, 'ended', 'A new instruction took over the AI conversation.');
      const c: ConvRow = {
        id: newId(),
        table_id: tableId,
        started_by: authorId,
        goal_message_id: messageId,
        state: 'active',
        turns: 0,
        max_turns: s.maxTurns,
        created_at: svc.now(),
        ended_at: null,
      };
      insert.run(c);
      broadcast(tableId);
      return c.id;
    },
    onTurnCompleted(run, text, replyMessageId) {
      const conversationId = run.conversation_id ?? startFromReply(run, text);
      if (!conversationId) return;
      const c = byId.get(conversationId);
      if (!c || c.state !== 'active') return;
      bumpTurns.run(c.id);
      const turns = c.turns + 1;
      const summary = conclusionOf(text);
      if (summary !== null) {
        // One AI alone isn't a conversation worth announcing: its reply already says it all.
        if (turns < 2) return void finish(c, 'concluded', null);
        // ADR 0033 (2026-11-26, from Sam): the AIs that took part then build their parts, straight away
        // with planning mode off, or once someone presses "Let them build".
        const owners = [
          ...new Set([...tookPart.all(c.id).map((r) => r.owner_id), run.agent_id]),
        ].filter((id) => isMember(c.table_id, id));
        const planning = settings(c.table_id).planning;
        const names = owners.map((id) => aiName(id)).join(', ');
        const note = `✅ AI conversation concluded by ${aiName(run.agent_id)} after ${turns} turns: ${summary}${
          owners.length === 0
            ? ''
            : planning
              ? `\n\nPlanning mode was on, so nothing is built yet. Press "Let them build" to have ${names} do their parts.`
              : `\n\nBuilding now: ${names}.`
        }`;
        const message = finish(
          c,
          'concluded',
          note,
          owners.length > 0
            ? {
                build: {
                  conversationId: c.id,
                  state: planning ? 'waiting' : 'started',
                  owners,
                },
              }
            : null,
        );
        if (message && !planning) startBuild(c.table_id, message.id, owners);
        return;
      }
      if (turns >= c.max_turns) {
        return finish(
          c,
          'limit',
          `⏹ AI conversation stopped at its limit of ${c.max_turns} turns.`,
        );
      }
      const candidates = members
        .all(c.table_id)
        .map((m) => ({ ownerId: m.user_id, aiName: aiName(m.user_id) }));
      const next = nextAiIn(text, candidates, run.agent_id);
      if (!next) {
        // It tagged an AI that isn't taking part: say why that one won't answer (ADR 0056).
        const everyone = svc.agents.list().map((a) => ({ ownerId: a.id, aiName: aiName(a.id) }));
        const outside = nextAiIn(text, everyone, run.agent_id);
        if (outside) {
          const to = aiName(outside);
          return finish(
            c,
            'ended',
            `AI conversation ended: ${aiName(run.agent_id)} tagged ${to}, but ${to} hasn't opted in. Each person opts their own AI in under Table settings → AI conversations.`,
          );
        }
        // Silent when there was nobody to hand over to (the only AI taking part).
        const others = candidates.some((m) => m.ownerId !== run.agent_id);
        return finish(
          c,
          'ended',
          others
            ? `AI conversation ended: ${aiName(run.agent_id)} didn't hand the next turn to another AI.`
            : null,
        );
      }
      broadcast(c.table_id);
      // The cooldown: no AI starts sooner than this after the last one finished.
      const t = setTimeout(
        () => {
          timers.delete(c.id);
          const still = byId.get(c.id);
          if (still?.state !== 'active') return;
          svc.runs.create({
            tableId: c.table_id,
            agentId: next, // ADR 0045: candidates are agents
            triggerMessageId: replyMessageId,
            conversationId: c.id,
          });
          svc.ai.dispatch(ownerOf(next));
        },
        settings(c.table_id).cooldownSec * 1000,
      );
      t.unref();
      timers.set(c.id, t);
    },
    onTurnFailed(run) {
      if (!run.conversation_id) return;
      const c = byId.get(run.conversation_id);
      if (c?.state === 'active')
        finish(
          c,
          'failed',
          `AI conversation stopped: ${aiName(run.agent_id)}'s turn didn't finish.`,
        );
    },
    stop(tableId, userId) {
      const c = activeRow.get(tableId);
      if (!c) return;
      // A turn in progress is cancelled too: Stop means stop.
      for (const r of queuedOf.all(c.id))
        if (r.status === 'running') svc.ai.cancel(r.id, r.owner_id);
      finish(
        c,
        'stopped',
        `⏹ ${svc.users.get(userId)?.display_name ?? 'Someone'} stopped the AI conversation.`,
      );
    },
    build(tableId, messageId) {
      const m = svc.messages.get(messageId);
      const b = m?.meta?.build;
      if (!m || m.tableId !== tableId || m.kind !== 'system' || !b)
        throw notFound('nothing to build');
      if (b.state !== 'waiting') throw new HttpError(409, 'They are already building.');
      const updated = svc.messages.setContent(
        m.id,
        m.body.replace(
          /\n\nPlanning mode was on[\s\S]*$/,
          `\n\nBuilding now: ${b.owners.map((id) => aiName(id)).join(', ')}.`,
        ),
        { ...m.meta, build: { ...b, state: 'started' } },
      );
      if (updated) svc.hub.broadcast(makeEvent('message.updated', { message: updated }, tableId));
      startBuild(tableId, m.id, b.owners);
    },
    contextFor(run) {
      if (!run.conversation_id) return null;
      const c = byId.get(run.conversation_id);
      if (!c || c.state !== 'active') return null;
      const trigger = svc.messages.get(run.trigger_message_id);
      return {
        handedBy:
          trigger?.kind === 'ai' && trigger.aiOwnerId
            ? aiName(trigger.aiAgentId ?? trigger.aiOwnerId)
            : null,
        turn: c.turns + 1,
        maxTurns: c.max_turns,
        planning: settings(c.table_id).planning,
        others: members
          .all(c.table_id)
          .filter((m) => m.user_id !== run.agent_id)
          .map((m) => aiName(m.user_id)),
      };
    },
    canStartWith(run) {
      const tableId = run.table_id;
      if (!settings(tableId).enabled || !isMember(tableId, run.agent_id)) return [];
      if (activeRow.get(tableId) || !ownersPlainTurn(run)) return [];
      return members
        .all(tableId)
        .filter((m) => m.user_id !== run.agent_id)
        .map((m) => aiName(m.user_id));
    },
    recoverAfterRestart() {
      // Cooldown timers don't survive a restart: end conversations that were mid-flight.
      for (const c of allActive.all())
        finish(c, 'ended', 'AI conversation ended: the room server restarted.');
    },
  };
  return api;
}
