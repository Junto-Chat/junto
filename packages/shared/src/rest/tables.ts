import { z } from 'zod';
import { parseGitHubUrl } from '../github';
import { Ulid } from '../ids';
import { Timestamp } from '../schema-helpers';
import { ReactionSet } from './reactions';

/**
 * A table slug is its directory name under /workspace, so this regex is a security boundary:
 * lowercase letters, digits and dashes, 1–40 chars, never starting with '.' or '-'.
 */
export const TableSlug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'invalid table slug');

export const TableName = z.string().trim().min(1).max(100);
export const RetentionDays = z.number().int().min(1).max(3650);
export const DEFAULT_AUTO_COMPRESS_TOKENS = 50_000;
export const AutoCompressTokens = z.number().int().positive();
export const RepoStatus = z.enum(['cloning', 'ready', 'error']);
/** ADR 0039: AIs answer their owner's messages only when tagged, or always (unless told not to). */
export const AiReplies = z.enum(['tagged', 'always']);
export type AiReplies = z.infer<typeof AiReplies>;
export type RepoStatus = z.infer<typeof RepoStatus>;
/**
 * ADR 0041: a table icon is a small raster image as a data URL (the web app resizes uploads to
 * 64 px PNG). No SVG: it's only ever shown via <img>, but raster-only keeps it inert anywhere.
 */
export const TABLE_ICON_MAX_CHARS = 60_000;
export const TableIcon = z
  .string()
  .max(TABLE_ICON_MAX_CHARS, 'icon image is too large')
  .regex(
    /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/,
    'icon must be a PNG, JPEG or WebP image',
  );

/** SPEC §5 tables, plus per-user unread state. */
export const Table = z.object({
  id: Ulid,
  slug: TableSlug,
  name: TableName,
  repoPath: z.string(),
  remoteUrl: z.string().nullable(),
  defaultBranch: z.string().nullable(),
  retentionDays: RetentionDays.nullable(),
  archived: z.boolean(),
  /** ADR 0038: the workspace runs the setup script by itself (table created, container start). */
  autoSetup: z.boolean(),
  aiReplies: AiReplies,
  autoCompressTokens: AutoCompressTokens.default(DEFAULT_AUTO_COMPRESS_TOKENS),
  /** ADR 0041: null = the default seats mark. */
  icon: TableIcon.nullable(),
  /** ADR 0042: the five quick reactions offered here. */
  reactions: z.array(z.string()),
  createdBy: Ulid,
  createdAt: Timestamp,
  repoStatus: RepoStatus,
  unreadCount: z.number().int().nonnegative(),
  hasUnreadMention: z.boolean(),
  lastReadMessageId: Ulid.nullable(),
  /** ADR 0045: which of your agents answers your untagged messages and whispers here (null: your first). */
  myMainAgentId: Ulid.nullable().optional(),
});
export type Table = z.infer<typeof Table>;

export const TableList = z.object({ tables: z.array(Table) });
export type TableList = z.infer<typeof TableList>;

/** POST /api/tables (SPEC §8.1). No cloneUrl = an empty repo (`git init`). */
export const CreateTable = z.object({
  name: TableName,
  repo: z
    .object({
      cloneUrl: z
        .string()
        .trim()
        .refine((u) => parseGitHubUrl(u) !== null, {
          message: 'must be https://github.com/<owner>/<repo>',
        })
        .optional(),
    })
    .default({}),
});
export type CreateTable = z.infer<typeof CreateTable>;

/** PATCH /api/tables/:id. Renaming never changes the slug or folder. null retention = keep forever. */
export const UpdateTable = z.object({
  name: TableName.optional(),
  /** The GitHub remote used by Fetch/Pull/Push (SPEC F9). Never read from .git/config. */
  remoteUrl: z
    .string()
    .trim()
    .refine((u) => parseGitHubUrl(u) !== null, {
      message: 'must be https://github.com/<owner>/<repo>',
    })
    .nullable()
    .optional(),
  retentionDays: RetentionDays.nullable().optional(),
  archived: z.boolean().optional(),
  autoSetup: z.boolean().optional(),
  aiReplies: AiReplies.optional(),
  autoCompressTokens: AutoCompressTokens.optional(),
  /** null = back to the default mark. */
  icon: TableIcon.nullable().optional(),
  /** null = back to the defaults. */
  reactions: ReactionSet.nullable().optional(),
  defaultBranch: z
    .string()
    .trim()
    .min(1)
    .max(250)
    .regex(/^[^\s~^:?*[\\]+$/, 'not a valid branch name')
    .optional(),
});
export type UpdateTable = z.infer<typeof UpdateTable>;

export const TableIdParams = z.object({ id: Ulid });
