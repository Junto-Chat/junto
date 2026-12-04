import { z } from 'zod';
import { Ulid } from '../ids';
import { LIMITS } from '../limits';
import { MessageBody } from './messages';

/** Whispers (ADR 0034): a private conversation between a person and their own AI at a table. */
export const CreateWhisper = z
  .object({
    body: MessageBody,
    attachmentIds: z.array(Ulid).max(LIMITS.attachmentsPerMessage).optional(),
  })
  .refine((m) => m.body.trim().length > 0 || (m.attachmentIds?.length ?? 0) > 0, {
    message: 'must not be empty',
    path: ['body'],
  });
export type CreateWhisper = z.infer<typeof CreateWhisper>;

/** POST /api/tables/:id/whispers/share: post agreed text to the table, as your AI. */
export const ShareWhisper = z.object({ text: MessageBody.refine((s) => s.trim().length > 0) });
