import { z } from 'zod';
import { Ulid } from '../ids';
import { MessageKind } from './messages';
import { ChangesResponse } from './snapshots';
import { RunConversation } from './collab';

export const RunMode = z.enum(['turn', 'handoff']);
export const RunStatus = z.enum(['queued', 'running', 'completed', 'cancelled', 'failed']);
export type RunStatus = z.infer<typeof RunStatus>;

export const RunIdParams = z.object({ runId: Ulid });
export const RunContextQuery = z.object({ chatOnly: z.literal('1').optional() });
export const PROJECT_CONTEXT_DOC_CHARS = 1_950;

/**
 * The repo's own agent instructions (CLAUDE.md, AGENTS.md), sent at the start of each Claude session (ADR 0023).
 * `text` is null when the file exists but wasn't read (a symlink, too large, binary): the AI reads it itself.
 */
export const ProjectDoc = z.object({ path: z.string(), text: z.string().nullable() });
export type ProjectDoc = z.infer<typeof ProjectDoc>;

/** GET /api/runs/:runId/context (owner only, ADR 0014). */
export const RunContext = z.object({
  run: z.object({ id: Ulid, mode: RunMode, triggerMessageId: Ulid, replyMessageId: Ulid }),
  table: z.object({ id: Ulid, name: z.string(), slug: z.string(), repoPath: z.string() }),
  /** The Room (the whole room server, ADR 0027), for the §6.1 prompt. */
  roomName: z.string(),
  owner: z.object({
    id: Ulid,
    displayName: z.string(),
    aiName: z.string(),
    gitEmail: z.string().nullable(),
    slug: z.string(),
    /** The owner's GitHub login, for the commit author (no email). Optional for older servers. */
    gitUser: z.string().nullable().optional(),
    /** ADR 0043: the owner's notes on this AI's character, if any. Optional for older servers. */
    character: z.string().nullable().optional(),
  }),
  sshAlias: z.string(),
  session: z.object({
    id: Ulid,
    claudeSessionId: z.string().nullable(),
    lastSeenMessageId: Ulid.nullable(),
    /**
     * Fingerprint of the instructions its Claude session started with (ADR 0035); null = unknown (older).
     * Absent from older servers, which the helper treats as "don't refresh".
     */
    promptHash: z.string().nullable().optional(),
    /** A recent, measured thread. The helper checks that its launch configuration still matches. */
    resumableThreadKey: z.string().length(64).optional(),
  }),
  /** The server supplied bounded chat for either a new thread or a recent resumption. */
  chatOnly: z.literal(true).optional(),
  previousHandoff: z.string().nullable(),
  previousHandoffPrivate: z.literal(true).optional(),
  trigger: z.object({
    id: Ulid,
    body: z.string(),
    replyTo: z.object({ authorName: z.string(), body: z.string() }).nullable(),
    /** A whisper from the owner (ADR 0034): private between them and this AI. */
    private: z.boolean().optional(),
    /**
     * Who wrote it, when that isn't this AI's owner: someone at the table started an AI its owner
     * opted in to AI conversations (ADR 0033).
     */
    authorName: z.string().optional(),
    /** ADR 0033: a build turn after a conversation concluded; the body is the conclusion. */
    build: z.boolean().optional(),
    /** ADR 0059: the app reports that this AI's push or deploy request was declined or failed. */
    approvalResult: z.boolean().optional(),
  }),
  messages: z.array(
    z.object({
      id: Ulid,
      createdAt: z.number(),
      kind: MessageKind,
      authorName: z.string(),
      body: z.string(),
      /** A decided approval since the previous turn. Give it priority in the prompt. */
      approval: z.literal(true).optional(),
      /** This message or reaction is eligible for the incremental prompt on resume. */
      sinceLastTurn: z.literal(true).optional(),
      /** A whisper between the owner and this AI (ADR 0034). */
      private: z.boolean().optional(),
    }),
  ),
  /** User id → names, to render mention tokens as @Name. */
  names: z.record(z.string(), z.object({ displayName: z.string(), aiName: z.string() })),
  changes: ChangesResponse,
  projectDocs: z.array(ProjectDoc),
  /** Set when this turn is part of an AI conversation (ADR 0033). Older servers don't send it. */
  conversation: RunConversation.nullable().optional(),
  /** AIs this plain turn can start a conversation with by tagging one (ADR 0056). Older servers don't send it. */
  canStartWith: z.array(z.string()).optional(),
});
export type RunContext = z.infer<typeof RunContext>;

/** GET /api/server-info (for `junto join`). */
export const ServerInfo = z.object({
  appUrl: z.string(),
  workspaceHost: z.string(),
  sshAlias: z.string(),
  tailnet: z.string().nullable(),
  version: z.string(),
});
export type ServerInfo = z.infer<typeof ServerInfo>;

/** One row of an AI run's activity log (meta.activity on the run's ai_activity message). */
export const ActivityEntry = z.object({
  id: z.string().max(200),
  kind: z.enum(['command', 'tool']),
  summary: z.string().max(2000),
  output: z.string().optional(),
  status: z.enum(['running', 'done', 'error', 'blocked']),
});
export type ActivityEntry = z.infer<typeof ActivityEntry>;

/** meta.ai on an AI reply message. */
export const AiReplyMeta = z.object({
  streaming: z.boolean(),
  status: RunStatus,
  costUsd: z.number().optional(),
  numTurns: z.number().optional(),
  durationMs: z.number().optional(),
});
export type AiReplyMeta = z.infer<typeof AiReplyMeta>;
