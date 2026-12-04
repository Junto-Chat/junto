import { z } from 'zod';
import { Ulid } from '../ids';

/** AI conversations at a table (ADR 0033). */
export const ConversationStatus = z.enum([
  'active',
  'concluded',
  'stopped',
  'limit',
  'ended',
  'failed',
]);

export const ConversationState = z.object({
  id: Ulid,
  state: ConversationStatus,
  turns: z.number().int().nonnegative(),
  maxTurns: z.number().int().positive(),
  planning: z.boolean(),
  /** The AIs taking part: opted in at this table (owner ids). Optional for older servers. */
  members: z.array(Ulid).optional(),
});
export type ConversationState = z.infer<typeof ConversationState>;

export const CollabLimits = {
  maxTurns: { min: 2, max: 50 },
  cooldownSec: { min: 3, max: 600 },
} as const;

/** GET /api/tables/:id/collab */
export const TableCollab = z.object({
  enabled: z.boolean(),
  planning: z.boolean(),
  maxTurns: z.number().int(),
  cooldownSec: z.number().int(),
  /** Whether the asking user's AI has opted in at this table. */
  optedIn: z.boolean(),
  /** AIs opted in here (owner ids). */
  members: z.array(Ulid),
  active: ConversationState.nullable(),
});
export type TableCollab = z.infer<typeof TableCollab>;

/** PATCH /api/tables/:id/collab: enabled / limits (host); planning (anyone at the table). */
export const UpdateTableCollab = z.object({
  enabled: z.boolean().optional(),
  planning: z.boolean().optional(),
  maxTurns: z
    .number()
    .int()
    .min(CollabLimits.maxTurns.min)
    .max(CollabLimits.maxTurns.max)
    .optional(),
  cooldownSec: z
    .number()
    .int()
    .min(CollabLimits.cooldownSec.min)
    .max(CollabLimits.cooldownSec.max)
    .optional(),
});
export type UpdateTableCollab = z.infer<typeof UpdateTableCollab>;

/** PUT /api/tables/:id/collab/me: opt your own AI in or out. */
/** PUT /api/tables/:id/collab/me: opt one of your agents in or out (ADR 0045; default your first). */
export const CollabOptIn = z.object({ on: z.boolean(), agentId: Ulid.optional() });

/** In the run context: tells the AI it's in a conversation (rendered by the helper). */
export const RunConversation = z.object({
  turn: z.number().int().positive(),
  maxTurns: z.number().int().positive(),
  planning: z.boolean(),
  /** The other AIs that can be handed the next turn, by name. */
  others: z.array(z.string()),
  /** The AI whose reply handed this turn over (null on the first turn, started by a human). */
  handedBy: z.string().nullable(),
});
export type RunConversation = z.infer<typeof RunConversation>;

/** POST /api/tables/:id/collab/build: start the build phase of a conclusion (ADR 0033). */
export const CollabBuild = z.object({ messageId: Ulid });
