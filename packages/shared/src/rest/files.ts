import { z } from 'zod';

const RelPath = z.string().max(4096);

export const TreeQuery = z.object({ path: RelPath.default('') });
export const TreeEntry = z.object({
  name: z.string(),
  type: z.enum(['file', 'dir', 'symlink', 'other']),
  size: z.number().int().nonnegative().optional(),
  ignored: z.boolean(),
});
export type TreeEntry = z.infer<typeof TreeEntry>;
export const TreeResponse = z.object({
  path: z.string(),
  entries: z.array(TreeEntry),
  truncated: z.boolean(),
});
export type TreeResponse = z.infer<typeof TreeResponse>;

export const FileQuery = z.object({ path: RelPath.min(1) });
export const FileResponse = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), content: z.string(), mtimeMs: z.number() }),
  z.object({ kind: z.literal('binary'), size: z.number() }),
  z.object({ kind: z.literal('tooLarge'), size: z.number() }),
]);
export type FileResponse = z.infer<typeof FileResponse>;

export const PutFile = z.object({ path: RelPath.min(1), content: z.string() });
export type PutFile = z.infer<typeof PutFile>;
export const PutFileResponse = z.object({ mtimeMs: z.number() });

export const FsOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('create'), path: RelPath.min(1) }),
  z.object({ op: z.literal('mkdir'), path: RelPath.min(1) }),
  z.object({ op: z.literal('delete'), path: RelPath.min(1) }),
  z.object({ op: z.literal('rename'), path: RelPath.min(1), to: RelPath.min(1) }),
]);
export type FsOp = z.infer<typeof FsOp>;
export const OkResponse = z.object({ ok: z.literal(true) });

export const FilesResponse = z.object({ files: z.array(z.string()), truncated: z.boolean() });
export type FilesResponse = z.infer<typeof FilesResponse>;
