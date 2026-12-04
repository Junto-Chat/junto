import { z } from 'zod';
import { Ulid } from '../ids';
import { Timestamp } from '../schema-helpers';

/** Which browser notifications a user wants (SPEC F9/F3; only while the tab is hidden). */
export const NotifyPrefs = z.object({
  mentions: z.boolean(),
  aiTagAttempts: z.boolean(),
  runs: z.boolean(),
  setupFailures: z.boolean(),
});
export type NotifyPrefs = z.infer<typeof NotifyPrefs>;
export const DEFAULT_NOTIFY_PREFS: NotifyPrefs = {
  mentions: true,
  aiTagAttempts: true,
  runs: true,
  setupFailures: true,
};

/** GET /api/tables/:id/sessions (owner's own, ADR 0020). */
export const SessionInfo = z.object({
  id: Ulid,
  status: z.enum(['active', 'archived']),
  startedAt: Timestamp,
  endedAt: Timestamp.nullable(),
  handoffSummary: z.string().nullable(),
  resumable: z.boolean(),
  /** ADR 0045: which of your agents the session belongs to. */
  agentId: Ulid.optional(),
});
export type SessionInfo = z.infer<typeof SessionInfo>;
export const SessionList = z.object({ sessions: z.array(SessionInfo) });
export const SessionParams = z.object({ id: Ulid, sid: Ulid });
/** POST /api/tables/:id/sessions/new and …/compress (ADR 0037). `private`: from the whisper panel. */
export const SessionCommand = z.object({ private: z.boolean().optional() });
export type SessionCommand = z.infer<typeof SessionCommand>;

/**
 * GET /api/tables/:id/usage?days=N (ADR 0047): what each of YOUR AIs cost at this table. Each person
 * pays for their own AIs, so nobody sees anyone else's. Cost is the agent's own estimate (on a
 * subscription it's the API-price equivalent, still the best measure of plan usage).
 */
export const UsageQuery = z.object({ days: z.coerce.number().int().min(1).max(90).default(7) });
export const AgentUsage = z.object({
  agentId: Ulid,
  turns: z.number().int(),
  handoffs: z.number().int(),
  costUsd: z.number(),
  inputTokens: z.number(),
  /** Portion of inputTokens from turns with no reported cache breakdown. */
  unclassifiedInputTokens: z.number().optional(),
  outputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheWriteTokens: z.number(),
  /** The active session's size after its last turn (what each new request re-sends). */
  contextTokens: z.number().int().nullable(),
});
export type AgentUsage = z.infer<typeof AgentUsage>;
export const TableUsage = z.object({ days: z.number().int(), agents: z.array(AgentUsage) });
export type TableUsage = z.infer<typeof TableUsage>;

/** One listening port reported by the workspace (SPEC F8). UNTRUSTED display data. */
export const Port = z.object({
  port: z.number().int().min(1).max(65535),
  address: z.string().max(64),
  process: z.string().max(64).nullable(),
  pid: z.number().int().nullable(),
  cwd: z.string().max(512).nullable().optional(),
  /** The tmux session the process runs in (e.g. "sam-web"), if any. */
  session: z.string().max(64).nullable().optional(),
  /** The reporter captured recent output for it (tmux pane or output file). */
  hasLogs: z.boolean().optional(),
  /** Where the process was started from (JUNTO_TABLE from a setup script, else its PWD). */
  startedIn: z.string().max(512).nullable().optional(),
});
export type Port = z.infer<typeof Port>;

/** GET /api/tables/:id/services/:port/logs: recent output, plain text (untrusted, ANSI stripped). */
export const ServiceLogs = z.object({ port: z.number().int(), text: z.string().nullable() });
export type ServiceLogs = z.infer<typeof ServiceLogs>;
export const ServicePortParams = z.object({
  id: Ulid,
  port: z.coerce.number().int().min(1).max(65535),
});
/** Something `tailscale serve` exposes from the workspace node (a URL on the tailnet, maybe public via Funnel). */
export const Served = z.object({
  url: z.string().max(300),
  target: z.string().max(300),
  targetPort: z.number().int().min(1).max(65535).nullable(),
  kind: z.enum(['https', 'tcp']),
  funnel: z.boolean(),
});
export type Served = z.infer<typeof Served>;
export const PortsFile = z.object({
  ts: Timestamp,
  ports: z.array(Port).max(200),
  /** Older reporters don't send it. */
  served: z.array(Served).max(50).optional(),
});
export const TablePorts = z.object({
  ts: Timestamp.nullable(),
  workspaceHost: z.string(),
  ports: z.array(Port.extend({ inTable: z.boolean() })),
  served: z.array(Served),
});
export type TablePorts = z.infer<typeof TablePorts>;

/** GET (everyone) / PATCH (host only) /api/settings/server. */
export const ServerSettings = z.object({
  snapshotRetentionDays: z.number().int().min(1).max(365),
  /** The Room's name (the whole room server, ADR 0027), e.g. "Pendoo". */
  roomName: z.string().trim().min(1).max(60),
});
export type ServerSettings = z.infer<typeof ServerSettings>;
