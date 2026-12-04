import { z } from 'zod';
import {
  Agent,
  AgentAuth,
  AgentEffort,
  AgentModel,
  AgentProvider,
  ProviderStatus,
} from '../rest/agents';
import { HelperBuild } from '../helper-build';
import { Ulid } from '../ids';
import { LIMITS } from '../limits';
import { Message, StoredMessageBody } from '../rest/messages';
import { Snapshot } from '../rest/snapshots';
import { Port } from '../rest/m8';
import { boundedString } from '../schema-helpers';
import { event } from './envelope';
import { ConversationState } from '../rest/collab';

// Payloads not yet specified (snapshot.created, git.changed, ports.updated) are added in the
// milestone that needs them.

export const AiStatus = z.enum(['offline', 'idle', 'thinking', 'running', 'error']);
export type AiStatus = z.infer<typeof AiStatus>;

// ---- Server → web ---------------------------------------------------------
export const PresenceEntry = z.object({
  userId: Ulid,
  online: z.boolean(),
  helperConnected: z.boolean(),
  aiStatus: AiStatus,
  /** Where the AI is working, when it's thinking or running. */
  aiTableId: Ulid.nullable().optional(),
  /** Every table it's working at (ADR 0032). */
  aiTableIds: z.array(Ulid).optional(),
});
export type PresenceEntry = z.infer<typeof PresenceEntry>;

export const MessageCreated = event('message.created', z.object({ message: Message }));
export const MessageUpdated = event('message.updated', z.object({ message: Message }));
/** The full presence list, sent on every change (tiny for a small team). */
export const PresenceUpdated = event(
  'presence.updated',
  z.object({ users: z.array(PresenceEntry) }),
);
export const TypingBroadcast = event('typing', z.object({ userId: Ulid }));
export const AiStatusChanged = event(
  'ai.status',
  z.object({
    ownerId: Ulid,
    /** ADR 0045: which agent (optional for older servers: the owner's first). */
    agentId: Ulid.optional(),
    status: AiStatus,
    queue: z.number().int().nonnegative(),
    /** The table the AI is working at (thinking/running), for the sidebar. */
    tableId: Ulid.nullable().optional(),
    /** Every table it's working at, when several run at once (ADR 0032). */
    tableIds: z.array(Ulid).optional(),
  }),
);
export const FsChanged = event(
  'fs.changed',
  z.object({ tableId: Ulid, paths: z.array(z.string()).max(LIMITS.fsChangedPaths) }),
);

/** Something in a table's git state changed (panel op, or an AI committing over SSH). */
export const GitChanged = event('git.changed', z.object({ tableId: Ulid }));

export const SnapshotCreated = event(
  'snapshot.created',
  z.object({ tableId: Ulid, snapshot: Snapshot }),
);

/** The workspace's listening ports changed (SPEC F8). */
export const PortsUpdated = event(
  'ports.updated',
  z.object({ ts: z.number().nullable(), ports: z.array(Port) }),
);

/** A table's AI conversation started, moved on a turn, or ended (ADR 0033). */
export const ConversationUpdated = event(
  'conversation.updated',
  z.object({ tableId: Ulid, conversation: ConversationState.nullable() }),
);

/** ADR 0045: someone added, changed or removed an agent. */
export const AgentsUpdated = event('agents.updated', z.object({ agents: z.array(Agent) }));

export const ServerToWeb = z.discriminatedUnion('type', [
  AgentsUpdated,
  MessageCreated,
  MessageUpdated,
  PresenceUpdated,
  TypingBroadcast,
  AiStatusChanged,
  FsChanged,
  GitChanged,
  SnapshotCreated,
  PortsUpdated,
  ConversationUpdated,
]);
export type ServerToWeb = z.infer<typeof ServerToWeb>;

// ---- Server → helper ------------------------------------------------------
export const AiRunRequested = event(
  'ai.run.requested',
  z.object({
    runId: Ulid,
    tableId: Ulid,
    triggerMessageId: Ulid,
    sessionId: Ulid,
    replyMessageId: Ulid,
    mode: z.enum(['turn', 'handoff']),
    /** ADR 0045: which agent, and its coding agent (optional for older servers: the first, Claude). */
    agentId: Ulid.optional(),
    provider: AgentProvider.optional(),
    model: AgentModel.optional(),
    effort: AgentEffort.optional(),
    /** ADR 0050: subscription sign-in or the laptop's saved API key (absent = environment as is). */
    auth: AgentAuth.optional(),
  }),
);
export const AiRunCancel = event('ai.run.cancel', z.object({ runId: Ulid }));

export const ServerToHelper = z.discriminatedUnion('type', [AiRunRequested, AiRunCancel]);
export type ServerToHelper = z.infer<typeof ServerToHelper>;

// ---- Helper → server ------------------------------------------------------
export const HelperHello = event(
  'helper.hello',
  z.object({
    version: z.string().min(1).max(64),
    sshAlias: z.string().min(1).max(255),
    claudeOk: z.boolean(),
    claudeVersion: z.string().max(64).nullable(),
    sshOk: z.boolean(),
    /** The running binary (null when run from source). Optional: older helpers don't send it. */
    build: HelperBuild.nullable().optional(),
    /** How many tables this helper can run at once (ADR 0032). Older helpers don't send it: 1. */
    maxParallel: z.number().int().min(1).max(8).optional(),
    /**
     * The runs this helper is actually running (ADR 0036). The server ends any other run it thinks is
     * running for this user (e.g. after a helper restart). Older helpers don't send it.
     */
    activeRunIds: z.array(Ulid).max(16).optional(),
    /** ADR 0045: which coding agents this helper can run, and whether each is installed and signed in. */
    providers: z.array(ProviderStatus).max(16).optional(),
  }),
);
export const HelperHeartbeat = event('helper.heartbeat', z.object({}));
export const AiRunStarted = event('ai.run.started', z.object({ runId: Ulid }));
export const AiRunDelta = event(
  'ai.run.delta',
  z.object({ runId: Ulid, textChunk: boundedString(LIMITS.aiDeltaBytes) }),
);
export const AiRunActivity = event(
  'ai.run.activity',
  z.object({
    runId: Ulid,
    /** The tool-use id: a result updates the entry its call created. */
    activityId: z.string().min(1).max(200),
    kind: z.enum(['command', 'tool']),
    status: z.enum(['running', 'done', 'error', 'blocked']).default('running'),
    summary: z.string().max(2000),
    output: boundedString(LIMITS.aiActivityOutputBytes).optional(),
  }),
);
export const AiRunCompleted = event(
  'ai.run.completed',
  z.object({
    runId: Ulid,
    text: StoredMessageBody,
    usage: z
      .object({
        costUsd: z.number().optional(),
        numTurns: z.number().optional(),
        durationMs: z.number().optional(),
        inputTokens: z.number().optional(),
        outputTokens: z.number().optional(),
        cacheReadTokens: z.number().optional(),
        cacheWriteTokens: z.number().optional(),
        contextTokens: z.number().int().positive().optional(),
        /** Identifies the measured provider thread and the launch configuration that produced it. */
        threadKey: z.string().length(64).optional(),
      })
      .optional(),
    claudeSessionId: z.string().min(1).max(128),
    /**
     * Files the agent made (e.g. Codex's built-in image tool), uploaded by the helper as the owner first:
     * attached to the reply and copied into the repo's generated/ folder (ADR 0050). Older servers ignore it.
     */
    attachmentIds: z.array(Ulid).max(LIMITS.attachmentsPerMessage).optional(),
  }),
);
export const AiRunFailed = event(
  'ai.run.failed',
  z.object({ runId: Ulid, error: z.string().max(4000) }),
);
export const SessionUpdated = event(
  'session.updated',
  z.object({
    sessionId: Ulid,
    claudeSessionId: z.string().min(1).max(128),
    lastSeenMessageId: Ulid.nullable(),
    lastSeenSnapshotId: Ulid.nullable(),
    /** Fingerprint of the AI instructions this Claude session started with (ADR 0035). */
    promptHash: z.string().max(64).optional(),
    /** It replaced the previous Claude session because the instructions changed (ADR 0035). */
    refreshed: z.boolean().optional(),
  }),
);

export const HelperToServer = z.discriminatedUnion('type', [
  HelperHello,
  HelperHeartbeat,
  AiRunStarted,
  AiRunDelta,
  AiRunActivity,
  AiRunCompleted,
  AiRunFailed,
  SessionUpdated,
]);
export type HelperToServer = z.infer<typeof HelperToServer>;

// ---- Web → server ---------------------------------------------------------
export const TypingFromWeb = event('typing', z.object({}));
export const TableRead = event('table.read', z.object({ lastReadMessageId: Ulid }));

export const WebToServer = z.discriminatedUnion('type', [TypingFromWeb, TableRead]);
export type WebToServer = z.infer<typeof WebToServer>;
