import { z } from 'zod';
import { Ulid } from '../ids';
import { Timestamp } from '../schema-helpers';

/** `down`: stop the services this table's setup started (ADR 0038). `deploy`: the deploy script (ADR 0040). */
export const SetupReason = z.enum(['table-created', 'manual', 'container-start', 'down', 'deploy']);
export const SetupState = z.enum(['requested', 'running', 'succeeded', 'failed']);
export type SetupState = z.infer<typeof SetupState>;

/** What the workspace's setup runner writes to runs/<id>/status.json. UNTRUSTED. */
export const RunnerStatus = z.object({
  id: Ulid,
  table: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  reason: SetupReason,
  requestedBy: Ulid.nullable().optional(),
  state: z.enum(['running', 'succeeded', 'failed']),
  exitCode: z.number().int().nullable().optional(),
  startedAt: Timestamp,
  endedAt: Timestamp.optional(),
  error: z.string().max(200).optional(),
});
export type RunnerStatus = z.infer<typeof RunnerStatus>;

export const SetupRun = z.object({
  id: Ulid,
  tableId: Ulid,
  reason: SetupReason,
  requestedBy: Ulid.nullable(),
  state: SetupState,
  exitCode: z.number().int().nullable(),
  startedAt: Timestamp.nullable(),
  endedAt: Timestamp.nullable(),
});
export type SetupRun = z.infer<typeof SetupRun>;

/** GET /api/tables/:id/setup */
export const SetupStatus = z.object({ hasScript: z.boolean(), lastRun: SetupRun.nullable() });
export type SetupStatus = z.infer<typeof SetupStatus>;

/** meta.setup on the table's system message for a run. Output is plain text, never Markdown. */
export const SetupMeta = z.object({
  runId: Ulid,
  state: SetupState,
  exitCode: z.number().int().nullable(),
  output: z.string(),
  outputTruncated: z.boolean(),
});
export type SetupMeta = z.infer<typeof SetupMeta>;
