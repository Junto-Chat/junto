import { z } from 'zod';
import { Ulid } from '../ids';

/**
 * Files and images sent in chat (ADR 0031). Uploaded first (POST /api/tables/:id/uploads, raw bytes),
 * then attached to a message by id. Only PNG/JPEG/GIF/WebP (checked by their bytes) are shown inline.
 */
export const Attachment = z.object({
  id: Ulid,
  name: z.string().min(1).max(120),
  /** The browser's declared type, for display only; never used to decide how the file is served. */
  mime: z.string().max(100),
  size: z.number().int().nonnegative(),
  /** True when the bytes are a PNG/JPEG/GIF/WebP image: shown inline. */
  image: z.boolean(),
});
export type Attachment = z.infer<typeof Attachment>;

export const AttachmentIdParams = z.object({ id: Ulid });
export const UploadQuery = z.object({ thumbnail: z.literal('1').optional() });
