import {
  PROJECT_CONTEXT_DOC_CHARS,
  type Message,
  type ProjectDoc,
  type RunContext,
} from '@junto/shared';
import type { TableRow } from '../db/tables';
import type { RunRow } from '../db/runs';
import { readFileSafe } from '../fs/safe-fs';
import { assertTableRoot, PathError } from '../fs/safe-path';
import { HttpError } from '../http-errors';
import { roomName } from '../room';
import type { Services } from '../services';
import { workspacePath } from '../uploads/upload-service';

const MAX_SINCE = 200;
const NEW_SESSION_MESSAGES = 20;
const RESUME_MAX_IDLE_MS = 5 * 60_000;
const RESUME_MAX_CONTEXT_TOKENS = 60_000;
const SKIP_KINDS = new Set(['ai_activity', 'change_feed']);
/** Agent-instruction files Claude Code would load from the repo if it ran there (ADR 0023). */
export const PROJECT_DOC_FILES = ['CLAUDE.md', '.claude/CLAUDE.md', 'AGENTS.md'] as const;
const PROJECT_DOC_BYTES = 64 * 1024;

/**
 * The table repo's agent instructions, read as untrusted data through the table guard (symlinks only inside the
 * table, e.g. AGENTS.md → CLAUDE.md), size-capped. A file that exists but can't be read safely is listed with
 * `text: null`; an exact duplicate of an earlier one is left out.
 */
async function projectDocs(
  svc: Services,
  table: TableRow,
  chatOnly: boolean,
): Promise<ProjectDoc[]> {
  if (table.repo_status !== 'ready') return [];
  let root: string;
  try {
    root = await assertTableRoot(svc.config.workspaceDir, table.slug);
  } catch (e) {
    if (e instanceof PathError) return [];
    throw e;
  }
  const docs: ProjectDoc[] = [];
  for (const path of PROJECT_DOC_FILES) {
    try {
      const r = await readFileSafe(root, path, PROJECT_DOC_BYTES);
      if (r.kind === 'binary') continue;
      const text = r.kind === 'text' ? r.content : null;
      if (text !== null && docs.some((d) => d.text === text)) continue;
      docs.push({ path, text });
    } catch (e) {
      if (!(e instanceof PathError)) throw e;
      // Missing: nothing to say. Refused (a symlink out of the table, a folder, …): the AI can look itself.
      if (e.statusCode !== 404) docs.push({ path, text: null });
    }
  }
  return chatOnly
    ? docs.map((d) =>
        d.text && d.text.trim().length > PROJECT_CONTEXT_DOC_CHARS ? { ...d, text: null } : d,
      )
    : docs;
}

/** Lowercase, tmux-friendly name for the owner ("john"), used in `{OWNER_SLUG}`. */
export function ownerSlug(displayName: string): string {
  const s = displayName
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/\s+/)[0]
    ?.replace(/[^a-z0-9]/g, '');
  return s || 'user';
}

/** The SSH alias for the workspace node (SPEC §7, G19). */
export function sshAlias(svc: Services, host?: string): string {
  if (svc.config.wsHostname) return svc.config.wsHostname;
  const first = host?.split('.')[0]?.split(':')[0];
  return first && /^[a-z0-9-]+$/.test(first) && first !== '127' ? `${first}-ws` : 'junto-dev-ws';
}

/** Everything the helper needs for the §6.1 and §6.2 prompts (ADR 0014). Owner only. */
export async function runContext(
  svc: Services,
  run: RunRow,
  userId: string,
  chatOnly = false,
): Promise<RunContext> {
  if (run.owner_id !== userId) throw new HttpError(403, 'not your run');
  if (!run.session_id || !run.reply_message_id) throw new HttpError(409, 'run has not started');
  const table = svc.tables.get(run.table_id)!;
  const owner = svc.users.get(run.owner_id)!;
  // ADR 0045: the agent this run is for (an owner's first agent has their id).
  const agent = svc.agents.get(run.agent_id);
  const session = svc.sessions.get(run.session_id)!;
  const trigger = svc.messages.get(run.trigger_message_id);
  if (!trigger) throw new HttpError(404, 'trigger message is gone');

  const authorName = (m: Message) => {
    if (m.kind === 'chat' && m.authorUserId)
      return svc.users.get(m.authorUserId)?.display_name ?? 'Someone';
    if (m.kind === 'ai' && m.aiOwnerId)
      return (
        svc.agents.get(m.aiAgentId ?? m.aiOwnerId)?.name ??
        svc.users.get(m.aiOwnerId)?.ai_name ??
        'AI'
      );
    return '(system)';
  };
  // Work logs (a finished run's in-progress text) would repeat what the final reply says.
  const keep = (m: Message) =>
    !SKIP_KINDS.has(m.kind) &&
    m.id !== trigger.id &&
    m.id !== run.reply_message_id &&
    !m.meta?.ai?.workLog;

  const publicHandoff = chatOnly && run.mode === 'handoff' && !run.private_to;
  const viewerId = publicHandoff ? null : run.owner_id;
  let messages: Message[];
  if (chatOnly) {
    messages = svc.messages.recentContext({
      tableId: table.id,
      before: run.mode === 'handoff' ? trigger.id : run.reply_message_id,
      after:
        session.context_after_message_id ??
        (!session.claude_session_id ? session.last_seen_message_id : null),
      exclude: trigger.id,
      viewerId,
      limit: NEW_SESSION_MESSAGES,
    });
  } else if (session.last_seen_message_id) {
    // As this run's owner's AI sees them: public messages plus that owner's own whispers (ADR 0034).
    messages = svc.messages
      .after(table.id, session.last_seen_message_id, MAX_SINCE, run.owner_id)
      .filter(keep);
  } else {
    // A brand-new session's first turn: the last 20 messages (ADR 0014).
    messages = svc.messages
      .page(table.id, trigger.id, NEW_SESSION_MESSAGES * 3)
      .messages.filter(keep)
      .slice(-NEW_SESSION_MESSAGES);
  }
  // Approval cards change in place (pending → done/failed), so they're not "new" messages. Add the ones
  // decided since the AI's last turn, so it hears how its push/deploy requests ended (ADR 0028).
  const lastSeenId =
    session.last_seen_message_id ?? (chatOnly ? session.context_after_message_id : null);
  const lastSeen = lastSeenId ? svc.messages.get(lastSeenId) : undefined;
  const previousRun = lastSeen?.runId ? svc.runs.get(lastSeen.runId) : undefined;
  const resumable =
    chatOnly &&
    run.mode === 'turn' &&
    session.claude_session_id &&
    session.context_tokens !== null &&
    session.context_tokens < RESUME_MAX_CONTEXT_TOKENS
      ? svc.runs.latestFinished(session.id)
      : undefined;
  const resumableThreadKey =
    resumable?.id === previousRun?.id &&
    resumable?.status === 'completed' &&
    (resumable.private_to ?? null) === (run.private_to ?? null) &&
    resumable.ended_at !== null &&
    svc.now() - resumable.ended_at < RESUME_MAX_IDLE_MS
      ? resumable.thread_key
      : null;
  // The preceding prompt was bounded by its opening reply, which precedes chat sent during that run.
  const previousPromptCutoff = resumableThreadKey ? previousRun?.reply_message_id : null;
  const approvals = new Set<string>();
  if (lastSeen) {
    const have = new Set(messages.map((m) => m.id));
    // From the start of the turn that ended there: its context was built before anything decided
    // during it, so those outcomes are news too.
    const since = previousRun?.started_at ?? lastSeen.createdAt;
    for (const a of svc.brokerDb.decidedSince(table.id, since)) {
      const card = a.message_id ? svc.messages.get(a.message_id) : undefined;
      if (!card || (card.privateTo && card.privateTo !== viewerId)) continue;
      approvals.add(card.id);
      if (!have.has(card.id)) messages.push(card);
    }
  }
  // Emoji reactions since the AI's last turn (ADR 0042), as one line each after the messages.
  // Only on messages this AI may see: public ones, plus its own owner's whispers.
  const reactionLines: RunContext['messages'] = [];
  if (lastSeen && (!chatOnly || run.mode !== 'handoff')) {
    const since = previousRun?.started_at ?? lastSeen.createdAt;
    for (const r of svc.messages.reactionsSince(table.id, since)) {
      const target = svc.messages.get(r.message_id);
      if (!target || (target.privateTo && target.privateTo !== run.owner_id)) continue;
      const whose =
        target.kind === 'ai' && target.aiOwnerId === run.owner_id
          ? 'your reply'
          : `${authorName(target)}'s message`;
      const excerpt = target.body.replace(/\s+/g, ' ').trim();
      const quoted = excerpt.length > 100 ? `${excerpt.slice(0, 100)}…` : excerpt;
      reactionLines.push({
        id: r.id,
        createdAt: r.created_at,
        kind: 'chat',
        authorName: svc.users.get(r.user_id)?.display_name ?? 'Someone',
        body: `reacted ${r.emoji} to ${whose}${quoted ? ` "${quoted}"` : ''}`,
        ...(resumableThreadKey ? { sinceLastTurn: true } : {}),
        ...(target.privateTo ? { private: true } : {}),
      });
    }
  }
  // Files sent with a message (ADR 0031): name, size and where the AI can open its copy.
  const withAttachments = (m: Message): string => {
    const list = m.meta?.attachments ?? [];
    if (list.length === 0) return m.body;
    const lines = list.map((a) => {
      const row = svc.attachments.get(a.id);
      const where = row ? workspacePath(table.slug, row) : null;
      return `[attached: ${a.name} (${a.mime}, ${a.size} bytes)${where ? ` at ${where}` : ''}]`;
    });
    return [m.body, ...lines].filter(Boolean).join('\n');
  };
  const replyToMsg = trigger.replyTo ? svc.messages.get(trigger.replyTo) : undefined;
  // Someone else's whisper never reaches this AI (ADR 0034).
  const replyTo =
    replyToMsg && (!replyToMsg.privateTo || replyToMsg.privateTo === run.owner_id)
      ? replyToMsg
      : undefined;
  const previous =
    !chatOnly && !session.last_seen_message_id
      ? svc.sessions.lastArchived(table.id, run.agent_id)
      : undefined;
  const previousHandoff = chatOnly ? session.context_handoff : (previous?.handoff_summary ?? null);
  const previousHandoffPrivate = session.context_handoff_private === 1;
  // Names for mention tokens: people by user id, agents by agent id (ADR 0045; a first agent shares its
  // owner's id, so that entry serves both).
  const people = new Map(svc.users.list().map((u) => [u.id, u]));
  const names: Record<string, { displayName: string; aiName: string }> = {};
  for (const a of svc.agents.list()) {
    if (!people.has(a.id))
      names[a.id] = {
        displayName: people.get(a.owner_id)?.display_name ?? 'Someone',
        aiName: a.name,
      };
  }
  for (const u of people.values()) names[u.id] = { displayName: u.display_name, aiName: u.ai_name };

  return {
    run: {
      id: run.id,
      mode: run.mode,
      triggerMessageId: trigger.id,
      replyMessageId: run.reply_message_id,
    },
    table: {
      id: table.id,
      name: table.name,
      slug: table.slug,
      repoPath: `/workspace/${table.slug}`,
    },
    roomName: roomName(svc),
    owner: {
      id: owner.id,
      displayName: owner.display_name,
      aiName: agent?.name ?? owner.ai_name,
      gitEmail: owner.git_email,
      slug: ownerSlug(owner.display_name),
      gitUser: svc.github.status(owner.id).githubLogin,
      character: (agent ? agent.character : owner.ai_character) ?? null,
    },
    sshAlias: sshAlias(svc),
    session: {
      id: session.id,
      claudeSessionId: session.claude_session_id,
      lastSeenMessageId: session.last_seen_message_id,
      promptHash: session.prompt_hash ?? null,
      ...(resumableThreadKey ? { resumableThreadKey } : {}),
    },
    ...(chatOnly ? { chatOnly: true } : {}),
    previousHandoff: publicHandoff && previousHandoffPrivate ? null : previousHandoff,
    ...(chatOnly && previousHandoff && previousHandoffPrivate && !publicHandoff
      ? { previousHandoffPrivate: true as const }
      : {}),
    trigger: {
      id: trigger.id,
      body: withAttachments(trigger),
      ...(trigger.privateTo ? { private: true } : {}),
      ...(trigger.kind === 'system' && trigger.meta?.build ? { build: true } : {}),
      ...(trigger.kind === 'system' && trigger.meta?.approvalResult
        ? { approvalResult: true }
        : {}),
      ...(trigger.kind === 'chat' && trigger.authorUserId && trigger.authorUserId !== run.owner_id
        ? { authorName: authorName(trigger) }
        : {}),
      replyTo: replyTo ? { authorName: authorName(replyTo), body: replyTo.body } : null,
    },
    messages: messages
      .map((m) => ({
        id: m.id,
        createdAt: m.createdAt,
        kind: m.kind,
        authorName: authorName(m),
        body: withAttachments(m),
        ...(chatOnly && approvals.has(m.id) ? { approval: true as const } : {}),
        ...(previousPromptCutoff && m.id > previousPromptCutoff && m.runId !== previousRun?.id
          ? { sinceLastTurn: true as const }
          : {}),
        ...(m.privateTo ? { private: true } : {}),
      }))
      .concat(reactionLines),
    names,
    changes: await svc.snap.changes(
      table.id,
      session.last_seen_snapshot_id ?? undefined,
      !chatOnly,
    ),
    projectDocs: chatOnly && run.mode === 'handoff' ? [] : await projectDocs(svc, table, chatOnly),
    conversation: svc.convos.contextFor(run),
    canStartWith: svc.convos.canStartWith(run),
  };
}
