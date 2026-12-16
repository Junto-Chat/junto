import {
  DEFAULT_AUTO_COMPRESS_TOKENS,
  LIMITS,
  makeEvent,
  mentionsAllAis,
  utf8Bytes,
  type ActivityEntry,
  type AiStatus,
  type HelperToServer,
  type Message,
  type MessageMeta,
  type RunStatus,
} from '@junto/shared';
import type { RunRow } from '../db/runs';
import type { SessionRow } from '../db/sessions';
import type { UserRow } from '../db/users';
import { HttpError } from '../http-errors';
import { scrubSecrets } from '../secrets/scrub';
import type { Services } from '../services';
import { copyIntoRepo, toAttachment } from '../uploads/upload-service';

const DELTA_BROADCAST_MS = 150;
const DELTA_PERSIST_MS = 1000;
export const HELPER_GRACE_MS = 60_000;
/** ADR 0039: an untagged reply starts this long after the author's last message… */
export const AUTO_REPLY_AFTER_MESSAGE_MS = 3_000;
/** …and after their last typing ping (the composer pings every second there, so ~3 s after they stop). */
export const AUTO_REPLY_AFTER_TYPING_MS = 4_000;
export const HEARTBEAT_TIMEOUT_MS = 45_000;
const MAX_ENTRY_OUTPUT = 16 * 1024;

/**
 * A running turn. Everything it posts stays where it was posted, in time order (from Sam): the start
 * message ("thinking…", with Stop), then each stretch of text and each batch of commands as its own
 * message as they happen, then the final reply.
 */
type Live = {
  /** All the text so far (for a failed run's notes). */
  text: string;
  lastBroadcast: number;
  lastPersist: number;
  timer?: NodeJS.Timeout;
  cancelRequested: boolean;
  /** Every command of the run, for the "worked for … · N commands" line. */
  entries: ActivityEntry[];
  /** The message the AI is writing into now (the start message until it runs a command), or null. */
  segmentId: string | null;
  segmentText: string;
  /** The current batch of commands (a new one starts after each stretch of text). */
  activityMessageId?: string;
  batch: ActivityEntry[];
  /** Which message holds each command, so a late result updates the right batch. */
  entryMessage: Map<string, string>;
  /** Text already posted as its own message (older helpers repeat it all in the final reply). */
  posted: string[];
};

const newLive = (segmentId: string | null): Live => ({
  text: '',
  lastBroadcast: 0,
  lastPersist: 0,
  cancelRequested: false,
  entries: [],
  segmentId,
  segmentText: '',
  batch: [],
  entryMessage: new Map(),
  posted: [],
});

export interface RunService {
  /** `/compress`: queue a handoff run in the same per-owner queue (ADR 0020, 0037). */
  requestHandoff(tableId: string, ownerId: string, privateTo?: string | null): void;
  /** `/new`: start a session with no earlier context, right away (ADR 0037). */
  startFresh(tableId: string, ownerId: string, privateTo?: string | null): void;
  /** After a chat message is stored: AI mentions create runs or "only X can run X's AI" notes. */
  onChatMessage(message: Message, author: UserRow, opts?: { noAi?: boolean }): void;
  /** ADR 0059: an AI's push or deploy request was declined or failed, so it gets a turn. */
  onApprovalResult(askingRunId: string, note: string): void;
  /** Check the sender's existing sessions when a human message is sent. */
  checkAutoCompress(tableId: string, ownerId: string): void;
  /** ADR 0039: the author is still typing, so a pending untagged reply waits. */
  onTyping(tableId: string, userId: string): void;
  dispatch(ownerId: string): void;
  onHelperEvent(userId: string, event: HelperToServer): Promise<void>;
  onHelperConnected(userId: string): void;
  onHelperDisconnected(userId: string): void;
  cancel(runId: string, userId: string): void;
  aiStatus(ownerId: string): AiStatus;
  recoverAfterRestart(): void;
  checkHeartbeats(): void;
  stop(): void;
}

const truncate = (s: string, max: number) => {
  if (utf8Bytes(s) <= max) return s;
  const half = Math.floor(max / 2);
  return `${s.slice(0, half)}\n…(truncated)…\n${s.slice(-half)}`;
};

/**
 * From mention to finished reply (SPEC F4, PLAN steps 6.5–6.8). One run per owner per table, up
 * to the owner's helper limit across tables (ADR 0032; it was one per owner, G22). Every helper event must belong to a running run of that helper's user.
 */
export function createRunService(svc: Services): RunService {
  const live = new Map<string, Live>();
  const graceTimers = new Map<string, NodeJS.Timeout>();
  /** Stops waiting for the helper to confirm (ADR 0036), by run id. */
  const cancelTimers = new Map<string, NodeJS.Timeout>();
  /** When each owner's helper (re)connected; its first hello after that reconciles runs (ADR 0036). */
  const reconcileFrom = new Map<string, number>();
  const clearCancel = (runId: string) => {
    clearTimeout(cancelTimers.get(runId));
    cancelTimers.delete(runId);
  };
  const lastError = new Set<string>();
  const now = () => svc.now();
  /** ADR 0039: untagged replies waiting for the author to pause, by `${tableId}:${ownerId}`. */
  const pendingAuto = new Map<
    string,
    { messageId: string; lastMessageAt: number; lastTypingAt: number; timer?: NodeJS.Timeout }
  >();
  const autoKey = (tableId: string, ownerId: string) => `${tableId}:${ownerId}`;
  function scheduleAuto(tableId: string, ownerId: string): void {
    const key = autoKey(tableId, ownerId);
    const p = pendingAuto.get(key);
    if (!p) return;
    clearTimeout(p.timer);
    const at = Math.max(
      p.lastMessageAt + AUTO_REPLY_AFTER_MESSAGE_MS,
      p.lastTypingAt + AUTO_REPLY_AFTER_TYPING_MS,
    );
    p.timer = setTimeout(() => fireAuto(tableId, ownerId), Math.max(0, at - now()));
    p.timer.unref?.();
  }
  function fireAuto(tableId: string, ownerId: string): void {
    const key = autoKey(tableId, ownerId);
    const p = pendingAuto.get(key);
    pendingAuto.delete(key);
    if (!p) return;
    const table = svc.tables.get(tableId);
    if (!table || table.archived || table.ai_replies !== 'always') return;
    // A run still waiting to start reads everything new when it starts: no second run.
    const agentId = svc.agents.mainAt(tableId, ownerId); // ADR 0045: your main agent here
    if (svc.runs.queuedTurnAt(agentId, tableId)) return;
    svc.runs.create({ tableId, ownerId, agentId, triggerMessageId: p.messageId });
    dispatch(ownerId);
  }
  /** Whether an untagged message is for the author's AI at an "always reply" table (ADR 0039). */
  function wantsAutoReply(message: Message, author: UserRow, noAi: boolean): boolean {
    const table = svc.tables.get(message.tableId);
    if (!table || table.ai_replies !== 'always' || noAi || message.privateTo) return false;
    // Talking to a person: mentioning someone, or replying to someone's message.
    if ((message.meta?.mentions ?? []).some((m) => m.kind === 'user' && m.userId !== author.id))
      return false;
    const parent = message.replyTo ? svc.messages.get(message.replyTo) : undefined;
    if (parent?.kind === 'chat' && parent.authorUserId && parent.authorUserId !== author.id)
      return false;
    // An AI conversation runs on tags and hand-overs; an offline helper would only post warnings.
    if (svc.convos.active(message.tableId)) return false;
    return svc.hub.hasHelper(author.id);
  }

  const ownerName = (id: string) => svc.users.get(id)?.display_name ?? 'Someone';
  /** An agent's name (ADR 0045); an owner's id is also their first agent's id. */
  const aiName = (id: string) => svc.agents.get(id)?.name ?? svc.users.get(id)?.ai_name ?? 'AI';
  /** Whose helper runs this agent. */
  const ownerOf = (agentId: string) => svc.agents.get(agentId)?.owner_id ?? agentId;

  /** Each of the owner's agents' status (ADR 0045: one event per agent). */
  function broadcastStatus(ownerId: string): void {
    const agents = svc.agents.ofOwner(ownerId);
    for (const agentId of agents.length > 0 ? agents.map((a) => a.id) : [ownerId]) {
      const running = svc.runs.runningOfAgent(agentId);
      svc.hub.broadcast(
        makeEvent('ai.status', {
          ownerId,
          agentId,
          status: aiStatus(agentId),
          queue: svc.runs.queuedOfAgent(agentId),
          tableId: running[0]?.table_id ?? null,
          tableIds: running.map((r) => r.table_id),
        }),
      );
    }
    svc.broadcastPresence();
  }

  /** An agent's status; an owner's id means their first agent. */
  function aiStatus(agentId: string): AiStatus {
    if (!svc.hub.hasHelper(ownerOf(agentId))) return 'offline';
    const running = svc.runs.runningOfAgent(agentId);
    if (running.length > 0) {
      const busy = running.some((r) => live.get(r.id)?.entries.some((e) => e.status === 'running'));
      return busy ? 'running' : 'thinking';
    }
    return lastError.has(agentId) ? 'error' : 'idle';
  }

  /** A system note; `privateTo` keeps a note about a whisper turn inside that whisper (ADR 0034). */
  function postSystem(
    tableId: string,
    body: string,
    meta: MessageMeta | null = null,
    privateTo: string | null = null,
  ): void {
    const message = svc.messages.create({ tableId, kind: 'system', body, meta, privateTo });
    svc.hub.broadcast(makeEvent('message.created', { message }, tableId));
  }

  function setReply(run: RunRow, body: string, ai: NonNullable<MessageMeta['ai']>): void {
    if (!run.reply_message_id) return;
    const message = svc.messages.setContent(run.reply_message_id, body, { ai });
    if (message) svc.hub.broadcast(makeEvent('message.updated', { message }, run.table_id));
  }

  /** A command (or its result): close the text being written, and add it to the current batch. */
  function upsertActivity(run: RunRow, l: Live, entry: ActivityEntry): void {
    const all = l.entries.findIndex((e) => e.id === entry.id);
    if (all >= 0)
      l.entries[all] = {
        ...l.entries[all]!,
        ...entry,
        output: entry.output ?? l.entries[all]!.output,
      };
    else l.entries.push(entry);
    // A result for a command in an earlier batch: update that batch where it is.
    const earlier = l.entryMessage.get(entry.id);
    if (earlier && earlier !== l.activityMessageId) {
      const m = svc.messages.get(earlier);
      const entries = (m?.meta?.activity?.entries ?? []).map((e) =>
        e.id === entry.id ? { ...e, ...entry, output: entry.output ?? e.output } : e,
      );
      const updated = svc.messages.setContent(earlier, activityBody(entries), {
        activity: { entries },
      });
      if (updated)
        svc.hub.broadcast(makeEvent('message.updated', { message: updated }, run.table_id));
      return;
    }
    if (all < 0) closeSegment(run, l); // text written before this command is done
    const i = l.batch.findIndex((e) => e.id === entry.id);
    if (i >= 0)
      l.batch[i] = { ...l.batch[i]!, ...entry, output: entry.output ?? l.batch[i]!.output };
    else l.batch.push(entry);
    const meta: MessageMeta = { activity: { entries: l.batch } };
    if (l.activityMessageId) {
      const message = svc.messages.setContent(l.activityMessageId, activityBody(l.batch), meta);
      if (message) svc.hub.broadcast(makeEvent('message.updated', { message }, run.table_id));
    } else {
      const message = svc.messages.create({
        tableId: run.table_id,
        privateTo: run.private_to ?? null,
        kind: 'ai_activity',
        aiOwnerId: run.owner_id,
        aiAgentId: run.agent_id,
        runId: run.id,
        body: activityBody(l.batch),
        meta,
      });
      l.activityMessageId = message.id;
      svc.hub.broadcast(makeEvent('message.created', { message }, run.table_id));
    }
    l.entryMessage.set(entry.id, l.activityMessageId);
  }

  const activityBody = (entries: ActivityEntry[]) =>
    truncate(
      entries.map((e) => (e.status === 'blocked' ? `blocked: ${e.summary}` : e.summary)).join('\n'),
      LIMITS.storedMessageBodyBytes,
    );

  /**
   * Stop writing into the current message: it keeps its text, where it is. The next text starts a new
   * message at the bottom, and the next command a new batch. An empty start message stays the run's
   * "thinking…" line (with Stop) until the end.
   */
  function closeSegment(run: RunRow, l: Live): void {
    clearTimeout(l.timer);
    l.timer = undefined;
    const id = l.segmentId;
    l.segmentId = null;
    if (id && l.segmentText.trim()) {
      l.posted.push(l.segmentText.trim());
      const message = svc.messages.setContent(
        id,
        truncate(l.segmentText.trim(), LIMITS.storedMessageBodyBytes),
        { ai: { streaming: false, status: 'completed' } },
      );
      if (message) svc.hub.broadcast(makeEvent('message.updated', { message }, run.table_id));
      l.activityMessageId = undefined;
      l.batch = [];
    }
    l.segmentText = '';
  }

  /** A new message for the next stretch of text, at the bottom. */
  function openSegment(run: RunRow, l: Live): string {
    const message = svc.messages.create({
      tableId: run.table_id,
      privateTo: run.private_to ?? null,
      kind: 'ai',
      aiOwnerId: run.owner_id,
      aiAgentId: run.agent_id,
      runId: run.id,
      body: '',
      meta: { ai: { streaming: true, status: 'running' } },
    });
    svc.hub.broadcast(makeEvent('message.created', { message }, run.table_id));
    l.segmentId = message.id;
    l.segmentText = '';
    return message.id;
  }

  /** The newest message in the run's conversation (the table, or the owner's whisper). */
  function newestId(run: RunRow): string | undefined {
    const [latest] = run.private_to
      ? svc.messages.whispers(run.table_id, run.private_to, undefined, 1).messages
      : svc.messages.page(run.table_id, undefined, 1).messages;
    return latest?.id;
  }

  /** The start message at the end of a run: if nothing was written into it, a "worked for" line. */
  function settleHeader(
    run: RunRow,
    l: Live | undefined,
    status: RunStatus,
    finalId?: string,
  ): void {
    if (!run.reply_message_id || run.reply_message_id === finalId) return;
    const header = svc.messages.get(run.reply_message_id);
    if (!header || header.body.trim()) return;
    const message = svc.messages.setContent(run.reply_message_id, '', {
      ai: {
        streaming: false,
        status,
        workLog: {
          finalReplyId: finalId ?? run.reply_message_id,
          durationMs: Math.max(0, now() - (run.started_at ?? now())),
          commands: l?.entries.length ?? 0,
        },
      },
    });
    if (message) svc.hub.broadcast(makeEvent('message.updated', { message }, run.table_id));
  }

  /** Finish a run that won't produce a result (failed, cancelled, offline, restart). */
  function endRun(run: RunRow, status: RunStatus, error: string, shortMessage: string): void {
    clearCancel(run.id);
    const l = live.get(run.id);
    clearTimeout(l?.timer);
    svc.runs.finish(run.id, status, error);
    // What was written stays where it is; the note goes at the bottom, unless the start message is still
    // the newest one (nothing happened yet), which then says it.
    if (l) closeSegment(run, l);
    if (run.reply_message_id && newestId(run) === run.reply_message_id) {
      const header = svc.messages.get(run.reply_message_id);
      const before = header?.body.trim() ? `${header.body.trim()}\n\n` : '';
      setReply(run, `${before}${shortMessage}`, { streaming: false, status });
    } else {
      settleHeader(run, l, status);
      const note = svc.messages.create({
        tableId: run.table_id,
        privateTo: run.private_to ?? null,
        kind: 'ai',
        aiOwnerId: run.owner_id,
        aiAgentId: run.agent_id,
        runId: run.id,
        body: shortMessage,
        meta: { ai: { streaming: false, status } },
      });
      svc.hub.broadcast(makeEvent('message.created', { message: note }, run.table_id));
    }
    if (status === 'failed' && l && error && error !== 'cancelled') {
      upsertActivity(run, l, {
        id: `error-${run.id}`,
        kind: 'tool',
        summary: `error: ${error.split('\n')[0]!.slice(0, 200)}`,
        output: truncate(error, MAX_ENTRY_OUTPUT),
        status: 'error',
      });
    }
    live.delete(run.id);
    if (status === 'failed') lastError.add(run.agent_id);
    if (status === 'failed') svc.convos.onTurnFailed(run);
  }

  function compressibleSessions(tableId: string, ownerId: string): SessionRow[] {
    return svc.agents.ofOwner(ownerId).flatMap(({ id }) => {
      const session = svc.sessions.getActive(tableId, id);
      return session?.claude_session_id ? [session] : [];
    });
  }

  function queueHandoffs(
    tableId: string,
    ownerId: string,
    sessions: SessionRow[],
    privateTo: string | null,
    auto = false,
  ): boolean {
    const waiting = sessions.filter(
      (session) => !svc.runs.hasPendingHandoff(session.agent_id, tableId),
    );
    if (!waiting.length) return false;
    const body = auto
      ? `Queued automatic compression for ${waiting
          .map(
            (x) =>
              `${aiName(x.agent_id)} (${(x.context_tokens ?? 0).toLocaleString('en-US')} tokens)`,
          )
          .join(', ')}.`
      : `${ownerName(ownerId)} asked ${waiting.map((x) => aiName(x.agent_id)).join(', ')} to compress ${waiting.length === 1 ? 'its session into a summary' : 'their sessions into summaries'}.`;
    const trigger = svc.db.transaction(() => {
      const message = svc.messages.create({ tableId, kind: 'system', body, privateTo });
      for (const session of waiting) {
        svc.runs.create({
          tableId,
          ownerId,
          agentId: session.agent_id,
          triggerMessageId: message.id,
          mode: 'handoff',
          privateTo,
          sessionId: session.id,
        });
      }
      return message;
    })();
    svc.hub.broadcast(makeEvent('message.created', { message: trigger }, tableId));
    return true;
  }

  /**
   * ADR 0047: each AI's session is compressed on its own once IT reaches the table's threshold. Every
   * session is billed on its own size, so compressing a small one alongside saves nothing. `agentId`
   * limits the check to one AI (the one about to run, or the one that just finished).
   */
  function maybeQueueAutoCompress(tableId: string, ownerId: string, agentId?: string): boolean {
    const table = svc.tables.get(tableId);
    if (!table || table.archived) return false;
    const threshold = table.auto_compress_tokens ?? DEFAULT_AUTO_COMPRESS_TOKENS;
    const over = compressibleSessions(tableId, ownerId).filter(
      (session) =>
        (!agentId || session.agent_id === agentId) &&
        !session.auto_compress_attempted &&
        (session.context_tokens ?? 0) >= threshold,
    );
    return over.length > 0 && queueHandoffs(tableId, ownerId, over, ownerId, true);
  }

  function checkAutoCompress(tableId: string, ownerId: string): void {
    if (svc.hub.hasHelper(ownerId) && maybeQueueAutoCompress(tableId, ownerId)) dispatch(ownerId);
  }

  function onApprovalResult(askingRunId: string, note: string): void {
    const asked = svc.runs.get(askingRunId);
    const table = asked && svc.tables.get(asked.table_id);
    // Offline or archived: the decided card is in its next context anyway.
    if (!asked || !table || table.archived || !svc.hub.hasHelper(asked.owner_id)) return;
    // A turn still waiting to start will read the result.
    if (svc.runs.queuedTurnAt(asked.agent_id, table.id)) return;
    const privateTo = asked.private_to ?? null;
    const message = svc.messages.create({
      tableId: table.id,
      kind: 'system',
      body: note,
      meta: { approvalResult: true },
      privateTo,
    });
    svc.hub.broadcast(makeEvent('message.created', { message }, table.id));
    svc.runs.create({
      tableId: table.id,
      ownerId: asked.owner_id,
      agentId: asked.agent_id,
      triggerMessageId: message.id,
      privateTo,
    });
    dispatch(asked.owner_id);
  }

  /** How many tables each owner's helper runs at once (its hello; older helpers: 1). ADR 0032. */
  const capacity = new Map<string, number>();

  function dispatch(ownerId: string): void {
    if (!svc.hub.hasHelper(ownerId)) {
      // F4.3: offline helper. Fail every queued run with one message each.
      for (let r = svc.runs.oldestQueued(ownerId); r; r = svc.runs.oldestQueued(ownerId)) {
        svc.runs.finish(r.id, 'failed', 'offline');
        svc.convos.onTurnFailed(r);
        postSystem(
          r.table_id,
          `${aiName(r.agent_id)} is offline. ${ownerName(ownerId)}, start your helper.`,
          { mentions: [{ kind: 'user', userId: ownerId }] },
          // A whisper's offline notice stays in the whisper, never the table's chat.
          r.private_to ?? null,
        );
      }
      broadcastStatus(ownerId);
      return;
    }
    // One run per table, up to the helper's limit across tables (ADR 0032).
    const limit = capacity.get(ownerId) ?? 1;
    while (svc.runs.runningAll(ownerId).length < limit) {
      const run = svc.runs.nextStartable(ownerId);
      if (!run) break;
      if (run.mode === 'turn' && maybeQueueAutoCompress(run.table_id, ownerId, run.agent_id))
        continue;
      if (run.mode === 'handoff' && run.session_id && !svc.sessions.startHandoff(run.session_id)) {
        svc.runs.finish(run.id, 'cancelled', 'session changed before compression');
        continue;
      }
      startRun(ownerId, run);
    }
    broadcastStatus(ownerId);
  }

  function startRun(ownerId: string, run: RunRow): void {
    const session = svc.sessions.activeOrCreate(run.table_id, run.agent_id);
    const reply = svc.messages.create({
      tableId: run.table_id,
      privateTo: run.private_to ?? null,
      kind: 'ai',
      aiOwnerId: ownerId,
      aiAgentId: run.agent_id,
      runId: run.id,
      body: '',
      meta: { ai: { streaming: true, status: 'running' } },
      replyTo: run.trigger_message_id,
    });
    svc.hub.broadcast(makeEvent('message.created', { message: reply }, run.table_id));
    svc.runs.start(run.id, session.id, reply.id);
    live.set(run.id, newLive(reply.id));
    lastError.delete(run.agent_id);
    const agent = svc.agents.get(run.agent_id);
    const sent = svc.hub.sendToHelper(
      ownerId,
      makeEvent('ai.run.requested', {
        runId: run.id,
        tableId: run.table_id,
        triggerMessageId: run.trigger_message_id,
        sessionId: session.id,
        replyMessageId: reply.id,
        mode: run.mode,
        agentId: run.agent_id,
        provider: agent?.provider ?? 'claude',
        ...(agent?.model ? { model: agent.model } : {}),
        ...(agent?.effort ? { effort: agent.effort } : {}),
        ...(agent?.auth ? { auth: agent.auth } : {}),
      }),
    );
    if (!sent)
      endRun(
        svc.runs.get(run.id)!,
        'failed',
        'helper went offline',
        `⚠ ${aiName(run.agent_id)} is offline.`,
      );
  }

  function flushDelta(run: RunRow, l: Live, force: boolean): void {
    const t = now();
    clearTimeout(l.timer);
    l.timer = undefined;
    const target = l.segmentId;
    if (!target) return;
    const persist = force || t - l.lastPersist >= DELTA_PERSIST_MS;
    const message: Message | undefined = persist
      ? svc.messages.setContent(target, truncate(l.segmentText, LIMITS.storedMessageBodyBytes), {
          ai: { streaming: true, status: 'running' },
        })
      : svc.messages.get(target);
    if (persist) l.lastPersist = t;
    l.lastBroadcast = t;
    if (message) {
      svc.hub.broadcast(
        makeEvent(
          'message.updated',
          { message: { ...message, body: truncate(l.segmentText, LIMITS.storedMessageBodyBytes) } },
          run.table_id,
        ),
      );
    }
  }

  async function complete(
    run: RunRow,
    p: Extract<HelperToServer, { type: 'ai.run.completed' }>['payload'],
  ): Promise<void> {
    clearCancel(run.id);
    const l = live.get(run.id);
    clearTimeout(l?.timer);
    if (run.mode === 'handoff') {
      // ADR 0020: archive the old session with its summary and start a fresh one.
      const summary = p.text.trim() || l?.text.trim() || '(no summary)';
      setReply(run, summary, { streaming: false, status: 'completed' });
      live.delete(run.id);
      if (run.session_id)
        svc.sessions.handOff(run.session_id, summary, run.table_id, run.agent_id, run.private_to);
      const chatCutoff = svc.messages.compressionChatCutoff(run.table_id, run.trigger_message_id);
      svc.runs.finish(run.id, 'completed', null, p.usage ?? null, chatCutoff);
      postSystem(
        run.table_id,
        `${ownerName(run.owner_id)} compressed ${aiName(run.agent_id)}'s session: it continues in a new one from this summary.`,
        { handoff: { summary, ownerId: run.owner_id } },
        run.private_to ?? null,
      );
      dispatch(run.owner_id);
      return;
    }
    // Older helpers send all the run's text as the reply: drop what was already posted on its own.
    let text = p.text.trim() || l?.text.trim() || '(no reply)';
    for (const before of l?.posted ?? []) {
      if (text.startsWith(before) && text.length > before.length)
        text = text.slice(before.length).trim();
    }
    const done = {
      streaming: false,
      status: 'completed' as const,
      ...(p.usage?.costUsd !== undefined ? { costUsd: p.usage.costUsd } : {}),
      ...(p.usage?.numTurns !== undefined ? { numTurns: p.usage.numTurns } : {}),
      ...(p.usage?.durationMs !== undefined ? { durationMs: p.usage.durationMs } : {}),
    };
    // ADR 0050: files the AI made (uploaded by its owner's helper just before this): the owner's own,
    // unattached uploads to this table only.
    const made = [...new Set(p.attachmentIds ?? [])]
      .map((id) => svc.attachments.get(id))
      .filter(
        (a): a is NonNullable<typeof a> =>
          !!a && a.table_id === run.table_id && a.uploader_id === run.owner_id && !a.message_id,
      );
    for (const a of made)
      await copyIntoRepo(svc, a).catch((e: unknown) => svc.log?.('generated/ copy failed', e));
    const attachments = made.map(toAttachment);
    const replyMeta = { ai: done, ...(attachments.length > 0 ? { attachments } : {}) };
    // Everything posted during the run stays where it is (from Sam). The final reply is the message the
    // AI is writing into, if that's still the newest one; otherwise it's posted fresh at the bottom.
    let replyId: string;
    if (l?.segmentId && newestId(run) === l.segmentId) {
      clearTimeout(l.timer);
      const message = svc.messages.setContent(
        l.segmentId,
        truncate(text, LIMITS.storedMessageBodyBytes),
        replyMeta,
      );
      if (message) svc.hub.broadcast(makeEvent('message.updated', { message }, run.table_id));
      replyId = l.segmentId;
    } else {
      if (l) closeSegment(run, l);
      const reply = svc.messages.create({
        tableId: run.table_id,
        privateTo: run.private_to ?? null,
        kind: 'ai',
        aiOwnerId: run.owner_id,
        aiAgentId: run.agent_id,
        runId: run.id,
        body: truncate(text, LIMITS.storedMessageBodyBytes),
        meta: replyMeta,
        replyTo: run.trigger_message_id,
      });
      svc.hub.broadcast(makeEvent('message.created', { message: reply }, run.table_id));
      replyId = reply.id;
    }
    for (const a of made) svc.attachments.attach(a.id, replyId);
    settleHeader(run, l, 'completed', replyId);
    live.delete(run.id);
    if (replyId) svc.convos.onTurnCompleted(run, text, replyId);
    // The AI's changes go into a snapshot before the session marks what it has seen.
    const table = svc.tables.get(run.table_id);
    if (table?.repo_status === 'ready') await svc.snap.snapshotNow(table.id).catch(() => {});
    if (run.session_id && replyId) {
      svc.sessions.markSeen(
        run.session_id,
        p.claudeSessionId,
        replyId,
        svc.snapshots.latest(run.table_id)?.id ?? null,
        p.usage?.contextTokens,
      );
    }
    // Completed only once the session reflects it, so the next run starts from the right place.
    svc.runs.finish(run.id, 'completed', null, p.usage ?? null);
    // Queue compression before dispatching the next turn so it can use the resulting handoff.
    maybeQueueAutoCompress(run.table_id, run.owner_id, run.agent_id);
    dispatch(run.owner_id);
  }

  return {
    requestHandoff(tableId, ownerId, privateTo = null) {
      // `/compress` is for your main AI here (ADR 0037); the others compress on their own (ADR 0047).
      const main = svc.agents.mainAt(tableId, ownerId);
      const session = compressibleSessions(tableId, ownerId).find((x) => x.agent_id === main);
      if (!session) throw new HttpError(409, 'No session to compress.');
      if (queueHandoffs(tableId, ownerId, [session], privateTo)) dispatch(ownerId);
    },

    startFresh(tableId, ownerId, privateTo = null) {
      const agentId = svc.agents.mainAt(tableId, ownerId); // ADR 0045: your main agent here
      if (svc.runs.runningAt(agentId, tableId))
        throw new HttpError(409, `Wait until ${aiName(agentId)} finishes its current run here.`);
      const note = svc.messages.create({
        tableId,
        kind: 'system',
        body: `${ownerName(ownerId)} started a new session for ${aiName(agentId)}: it only sees the chat from here on.`,
        privateTo,
      });
      // The note is the new session's starting point: only messages and file changes after it.
      svc.sessions.startFresh(tableId, agentId, note.id, svc.snapshots.latest(tableId)?.id ?? null);
      svc.hub.broadcast(makeEvent('message.created', { message: note }, tableId));
    },

    checkAutoCompress,
    onApprovalResult,

    onChatMessage(message, author, opts = {}) {
      checkAutoCompress(message.tableId, author.id);
      const aiMentions = (message.meta?.mentions ?? []).filter((m) => m.kind === 'ai');
      const allAis = mentionsAllAis(message.body);
      const key = autoKey(message.tableId, author.id);
      if (aiMentions.length === 0 && !allAis) {
        // ADR 0039: no tag. At an "always reply" table the author's AI answers once they pause.
        if (wantsAutoReply(message, author, opts.noAi === true)) {
          const p = pendingAuto.get(key);
          pendingAuto.set(key, {
            messageId: message.id,
            lastMessageAt: now(),
            lastTypingAt: 0,
            timer: p?.timer,
          });
          scheduleAuto(message.tableId, author.id);
        }
        return;
      }
      // ADR 0033 (2026-11-26, from Sam): a conversation starts only when a message tags two or more
      // AIs, or `@AIs` (every AI opted in at this table). It goes ahead between the opted-in ones; tagged
      // AIs that haven't opted in are left out with a note. A single tag is a plain turn of your own AI:
      // someone else's AI only runs on its owner's plan inside a conversation (from Sam).
      const tableId = message.tableId;
      const tagged = [...new Set(aiMentions.map((m) => m.userId))];
      const enabled = svc.convos.settings(tableId).enabled;
      const optedIn = (id: string) => svc.convos.isMember(tableId, id);
      /** One of the author's own agents (ADR 0045). */
      const mine = (id: string) => ownerOf(id) === author.id;
      if (allAis && !enabled) {
        postSystem(
          tableId,
          '@AIs starts an AI conversation, and those are off at this table. The host can turn them on in Table settings → AI conversations.',
        );
      }
      if (!allAis && !enabled && tagged.length >= 2) {
        postSystem(
          tableId,
          "Tagging several AIs starts an AI conversation, and those are off at this table, so they won't answer each other. The host can turn them on in Table settings → AI conversations.",
        );
      }
      const collab = enabled && (allAis || tagged.length >= 2);
      // Who takes part: the tagged AIs that opted in (in the order tagged), or with @AIs every opted-in
      // AI (the author's own first, then the tagged ones, then the rest).
      const participants = !collab
        ? []
        : allAis
          ? [
              ...new Set([
                ...[...svc.agents.ofOwner(author.id).map((a) => a.id), ...tagged].filter(optedIn),
                ...svc.convos.view(tableId, author.id).members,
              ]),
            ]
          : tagged.filter(optedIn);
      if (collab && allAis && participants.length === 0) {
        postSystem(
          tableId,
          'No AI has opted in to AI conversations at this table yet. Each person opts their own AI in under Table settings → AI conversations.',
        );
      }
      const inConversation = participants.length > 0;
      const allowed = (id: string) => (inConversation ? participants.includes(id) : mine(id));
      if (collab) {
        const left = tagged.filter((id) => !optedIn(id) && (inConversation || !mine(id)));
        if (left.length > 0) {
          const names = left.map((id) => aiName(id)).join(' and ');
          postSystem(
            tableId,
            `${names} ${left.length === 1 ? "hasn't" : "haven't"} opted in to AI conversations at this table${
              inConversation ? ', so the conversation goes ahead without them' : ''
            }. Each person opts their own AI in under Table settings → AI conversations.`,
            { mentions: left.map((id) => ({ kind: 'user' as const, userId: ownerOf(id) })) },
          );
        }
      }
      let first: string | null = inConversation ? participants[0]! : null;
      if (!inConversation) {
        for (const id of tagged) {
          if (allowed(id)) first ??= id;
          else if (!collab) {
            // §3.2: outside a conversation only the owner can run their AI. The owner sees it.
            postSystem(tableId, `Only ${ownerName(ownerOf(id))} can run ${aiName(id)}.`, {
              mentions: [{ kind: 'user', userId: ownerOf(id) }],
            });
          }
        }
      }
      if (!first) return;
      // A tag answers now, and its run reads the messages that were waiting.
      if (mine(first) || participants.some(mine)) {
        clearTimeout(pendingAuto.get(key)?.timer);
        pendingAuto.delete(key);
      }
      const conversationId = inConversation
        ? svc.convos.onHumanTag(tableId, author.id, message.id)
        : null;
      svc.runs.create({ tableId, agentId: first, triggerMessageId: message.id, conversationId });
      dispatch(ownerOf(first));
    },

    dispatch,

    onTyping(tableId, userId) {
      const p = pendingAuto.get(autoKey(tableId, userId));
      if (!p) return;
      p.lastTypingAt = now();
      scheduleAuto(tableId, userId);
    },

    async onHelperEvent(userId, event) {
      if (event.type === 'helper.hello') {
        svc.helperStatus.hello(userId, event.payload);
        capacity.set(userId, event.payload.maxParallel ?? 1);
        // ADR 0036: end runs the server thinks are running but this helper doesn't have (it restarted).
        // Older helpers don't send the list: keep the grace-period behaviour for them.
        // Only on the first hello after a (re)connect, and only runs started before it: a periodic
        // re-hello can't know about a run the server started a moment ago.
        const active = event.payload.activeRunIds;
        const since = reconcileFrom.get(userId);
        reconcileFrom.delete(userId);
        if (active && since !== undefined) {
          for (const run of svc.runs.runningAll(userId)) {
            if (active.includes(run.id) || (run.started_at ?? 0) > since) continue;
            endRun(
              run,
              'failed',
              'helper restarted',
              `⚠ ${aiName(run.agent_id)} restarted and the run was stopped.`,
            );
          }
        }
        broadcastStatus(userId);
        dispatch(userId);
        return;
      }
      if (event.type === 'helper.heartbeat') {
        svc.helperStatus.heartbeat(userId);
        return;
      }
      if (event.type === 'session.updated') {
        // The helper learned the Claude session id early (init event): keep it even if the run fails.
        const session = svc.sessions.get(event.payload.sessionId);
        if (session?.owner_id === userId && session.status === 'active') {
          svc.sessions.setClaudeSession(
            session.id,
            event.payload.claudeSessionId,
            event.payload.promptHash,
          );
          // ADR 0035: the helper started a fresh session because the AI instructions changed.
          if (event.payload.refreshed) {
            postSystem(
              session.table_id,
              `🔄 ${aiName(session.agent_id)} started a fresh session: its instructions were updated. It carries over a handoff summary of the previous one.`,
            );
          }
        }
        return;
      }
      // Everything else is about a run: it must be this user's, and running.
      const run = svc.runs.get(event.payload.runId);
      if (!run || run.owner_id !== userId || run.status !== 'running') return;
      const l = live.get(run.id) ?? newLive(run.reply_message_id);
      live.set(run.id, l);
      switch (event.type) {
        case 'ai.run.started':
          broadcastStatus(userId);
          return;
        case 'ai.run.delta': {
          // Text after a command goes into a new message at the bottom.
          if (!l.segmentId) openSegment(run, l);
          l.segmentText += event.payload.textChunk;
          if (utf8Bytes(l.segmentText) > LIMITS.storedMessageBodyBytes)
            l.segmentText = truncate(l.segmentText, LIMITS.storedMessageBodyBytes);
          l.text += event.payload.textChunk;
          if (utf8Bytes(l.text) > LIMITS.storedMessageBodyBytes)
            l.text = truncate(l.text, LIMITS.storedMessageBodyBytes);
          const since = now() - l.lastBroadcast;
          if (since >= DELTA_BROADCAST_MS) flushDelta(run, l, false);
          else l.timer ??= setTimeout(() => flushDelta(run, l, false), DELTA_BROADCAST_MS - since);
          return;
        }
        case 'ai.run.activity': {
          const p = event.payload;
          upsertActivity(run, l, {
            id: p.activityId,
            kind: p.kind,
            summary: scrubSecrets(p.summary),
            ...(p.output !== undefined
              ? { output: truncate(scrubSecrets(p.output), MAX_ENTRY_OUTPUT) }
              : {}),
            status: p.status,
          });
          broadcastStatus(userId);
          return;
        }
        case 'ai.run.completed':
          await complete(run, event.payload);
          return;
        case 'ai.run.failed': {
          const cancelled = l.cancelRequested || event.payload.error === 'cancelled';
          const err = scrubSecrets(event.payload.error);
          endRun(
            run,
            cancelled ? 'cancelled' : 'failed',
            err,
            cancelled ? '⏹ Stopped.' : `⚠ Run failed: ${err.split('\n')[0]!.slice(0, 200)}`,
          );
          dispatch(userId);
          return;
        }
      }
    },

    onHelperConnected(userId) {
      reconcileFrom.set(userId, now());
      clearTimeout(graceTimers.get(userId));
      graceTimers.delete(userId);
      broadcastStatus(userId);
    },

    onHelperDisconnected(userId) {
      broadcastStatus(userId);
      const runs = svc.runs.runningAll(userId);
      if (runs.length === 0) return;
      // The helper may reconnect and continue (it queues events). Fail only after a grace period.
      clearTimeout(graceTimers.get(userId));
      const t = setTimeout(() => {
        graceTimers.delete(userId);
        if (svc.hub.hasHelper(userId)) return;
        for (const run of runs) {
          const still = svc.runs.get(run.id);
          if (still?.status !== 'running') continue;
          endRun(
            still,
            'failed',
            'helper disconnected',
            `⚠ ${aiName(run.agent_id)} lost its connection and the run was stopped.`,
          );
        }
        dispatch(userId);
      }, svc.helperGraceMs);
      t.unref();
      graceTimers.set(userId, t);
    },

    cancel(runId, userId) {
      const run = svc.runs.get(runId);
      if (!run || run.owner_id !== userId) return;
      if (run.status === 'queued') {
        svc.runs.finish(run.id, 'cancelled', 'cancelled');
        broadcastStatus(userId);
      } else if (run.status === 'running') {
        const l = live.get(run.id);
        if (l) l.cancelRequested = true;
        if (!svc.hub.sendToHelper(userId, makeEvent('ai.run.cancel', { runId }))) {
          endRun(run, 'cancelled', 'cancelled', '⏹ Stopped.');
          dispatch(userId);
        } else if (!cancelTimers.has(runId)) {
          // The helper should confirm (failed: cancelled). If it doesn't, Stop still stops (ADR 0036).
          const t = setTimeout(() => {
            cancelTimers.delete(runId);
            const still = svc.runs.get(runId);
            if (still?.status !== 'running') return;
            endRun(still, 'cancelled', 'cancelled', '⏹ Stopped.');
            dispatch(userId);
          }, svc.cancelTimeoutMs);
          t.unref();
          cancelTimers.set(runId, t);
        }
      }
    },

    aiStatus,

    recoverAfterRestart() {
      svc.convos.recoverAfterRestart();
      for (const run of svc.runs.unfinished()) {
        svc.runs.finish(run.id, 'failed', 'server restarted');
        if (run.reply_message_id) {
          const msg = svc.messages.get(run.reply_message_id);
          const partial = msg?.body ? `${msg.body}\n\n` : '';
          setReply(run, `${partial}⚠ Run interrupted: the server restarted.`, {
            streaming: false,
            status: 'failed',
          });
        }
      }
    },

    /** No heartbeat for 45 s: treat the helper as gone (its socket may be half-open). */
    checkHeartbeats() {
      for (const u of svc.users.list()) {
        if (!svc.hub.hasHelper(u.id)) continue;
        const hs = svc.helperStatus.get(u.id);
        if (hs && now() - hs.last_heartbeat > HEARTBEAT_TIMEOUT_MS) svc.hub.dropHelper(u.id);
      }
    },

    stop() {
      for (const p of pendingAuto.values()) clearTimeout(p.timer);
      pendingAuto.clear();
      for (const t of graceTimers.values()) clearTimeout(t);
      for (const l of live.values()) clearTimeout(l.timer);
    },
  };
}
