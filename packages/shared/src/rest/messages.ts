import { z } from 'zod';
import { Ulid } from '../ids';
import { LIMITS } from '../limits';
import { Mention } from '../mentions';
import { ApprovalMeta } from './broker';
import { Attachment } from './uploads';
import { Reaction } from './reactions';
import { SetupMeta } from './setup';
import { ChangeFeedMeta } from './snapshots';
import { boundedString, Timestamp } from '../schema-helpers';

/** SPEC F3 message kinds. */
export const MessageKind = z.enum(['chat', 'ai', 'ai_activity', 'change_feed', 'system']);
export type MessageKind = z.infer<typeof MessageKind>;

/** A human-written body. */
export const MessageBody = boundedString(LIMITS.messageBodyBytes);
/** Any stored body (AI replies can be longer than human messages). */
export const StoredMessageBody = boundedString(LIMITS.storedMessageBodyBytes);

export const MessageMeta = z
  .object({
    mentions: z.array(Mention).optional(),
    setup: SetupMeta.optional(),
    changeFeed: ChangeFeedMeta.optional(),
    /** An AI's request (push to the default branch, deploy) waiting for its owner (ADR 0028). */
    approval: ApprovalMeta.optional(),
    /** Files and images sent with a chat message (ADR 0031). */
    attachments: z.array(Attachment).max(LIMITS.attachmentsPerMessage).optional(),
    /** AI reply: streaming state, run status and usage. */
    ai: z
      .object({
        streaming: z.boolean(),
        status: z.enum(['queued', 'running', 'completed', 'cancelled', 'failed']),
        costUsd: z.number().optional(),
        numTurns: z.number().optional(),
        durationMs: z.number().optional(),
        /**
         * This was the run's live placeholder; the final reply was posted fresh at the bottom so the
         * chat stays in completion order. Shown as one collapsed "worked for …" line.
         */
        workLog: z
          .object({ finalReplyId: Ulid, durationMs: z.number(), commands: z.number().int() })
          .optional(),
      })
      .optional(),
    /** ADR 0059: the app's note that an AI's push or deploy request was declined or failed. */
    approvalResult: z.literal(true).optional(),
    /** A session handoff summary (ADR 0020), shown collapsible. */
    handoff: z.object({ summary: z.string(), ownerId: Ulid.optional() }).optional(),
    /**
     * ADR 0033: on a conversation's conclusion, the build phase: each AI that took part gets a turn to do
     * its part. `waiting` until someone presses "Let them build" (planning mode was on).
     */
    build: z
      .object({
        conversationId: Ulid,
        state: z.enum(['waiting', 'started']),
        owners: z.array(Ulid),
      })
      .optional(),
    /** AI activity log for one run. Outputs are untrusted plain text. */
    activity: z
      .object({
        entries: z.array(
          z.object({
            id: z.string().max(200),
            kind: z.enum(['command', 'tool']),
            summary: z.string().max(2000),
            output: z.string().optional(),
            status: z.enum(['running', 'done', 'error', 'blocked']),
          }),
        ),
      })
      .optional(),
  })
  .catchall(z.unknown());
export type MessageMeta = z.infer<typeof MessageMeta>;

/** SPEC §5 messages. */
export const Message = z.object({
  id: Ulid,
  tableId: Ulid,
  kind: MessageKind,
  authorUserId: Ulid.nullable(),
  aiOwnerId: Ulid.nullable(),
  /** ADR 0045: which of the owner's agents (optional for older servers; same as aiOwnerId for the first). */
  aiAgentId: Ulid.nullable().optional(),
  body: StoredMessageBody,
  meta: MessageMeta.nullable(),
  replyTo: Ulid.nullable(),
  runId: Ulid.nullable(),
  createdAt: Timestamp,
  editedAt: Timestamp.nullable(),
  /** A whisper (ADR 0034): visible only to this person and their own AI. Absent = public. */
  privateTo: Ulid.nullable().optional(),
  /** Emoji reactions (ADR 0042), in the order first used. Absent = none. */
  reactions: z.array(Reaction).optional(),
});
export type Message = z.infer<typeof Message>;

/** POST /api/tables/:id/messages (SPEC §8.1). */
export const CreateMessage = z
  .object({
    body: MessageBody,
    replyTo: Ulid.optional(),
    /** Files uploaded first (ADR 0031); a message may be only attachments. */
    attachmentIds: z.array(Ulid).max(LIMITS.attachmentsPerMessage).optional(),
    /** ADR 0039: at a table where AIs always reply, the author's AI skips this message. */
    noAi: z.boolean().optional(),
  })
  .refine((m) => m.body.trim().length > 0 || (m.attachmentIds?.length ?? 0) > 0, {
    message: 'must not be empty',
    path: ['body'],
  });
export type CreateMessage = z.infer<typeof CreateMessage>;

/** GET /api/tables/:id/messages?before=&limit= */
export const MessagePageQuery = z.object({
  before: Ulid.optional(),
  sinceCompression: z.literal('1').optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(LIMITS.messagePageMax)
    .default(LIMITS.messagePageDefault),
});
export type MessagePageQuery = z.infer<typeof MessagePageQuery>;

/** Oldest → newest. */
export const MessagePage = z.object({
  messages: z.array(Message),
  hasMore: z.boolean(),
  /** Oldest public message kept at the latest handoff, or its trigger if the table was empty. */
  compressionCutoff: Ulid.optional(),
  /** The handoff's trigger sorts by recency even when the chat cutoff moves back. */
  compressionTriggerId: Ulid.optional(),
});
export type MessagePage = z.infer<typeof MessagePage>;
