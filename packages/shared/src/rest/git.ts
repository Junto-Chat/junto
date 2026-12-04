import { z } from 'zod';

const RelPath = z.string().min(1).max(4096);

export const GitFileKind = z.enum(['changed', 'renamed', 'unmerged', 'untracked']);
export const GitFile = z.object({
  path: z.string(),
  origPath: z.string().optional(),
  /** X and Y from `git status --porcelain=v2`: '.' means unchanged. */
  index: z.string().length(1),
  worktree: z.string().length(1),
  kind: GitFileKind,
});
export type GitFile = z.infer<typeof GitFile>;

export const GitStatus = z.object({
  branch: z.string().nullable(),
  detached: z.boolean(),
  /** No commits yet. */
  initial: z.boolean(),
  /** Compared with refs/remotes/origin/<branch> (updated by Fetch/Push). */
  remoteBranch: z.string().nullable(),
  ahead: z.number().int(),
  behind: z.number().int(),
  files: z.array(GitFile),
});
export type GitStatus = z.infer<typeof GitStatus>;

export const GitDiffQuery = z.object({
  path: RelPath,
  staged: z.enum(['true', 'false']).default('false'),
});
/** Two texts for Monaco's diff view. A missing side is ''. */
export const GitDiff = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), original: z.string(), modified: z.string() }),
  z.object({ kind: z.literal('binary') }),
  z.object({ kind: z.literal('tooLarge') }),
]);
export type GitDiff = z.infer<typeof GitDiff>;

export const GitPaths = z.object({ paths: z.array(RelPath).min(1).max(1000) });
export const GitPath = z.object({ path: RelPath });
export const GitCommitBody = z.object({ message: z.string().trim().min(1).max(10_000) });
export const GitCommitResult = z.object({ sha: z.string() });

export const GitBranch = z.object({
  name: z.string(),
  sha: z.string(),
  /** A branch that exists only as origin/<name>. */
  remoteOnly: z.boolean(),
});
export const GitBranches = z.object({
  current: z.string().nullable(),
  branches: z.array(GitBranch),
});
export type GitBranches = z.infer<typeof GitBranches>;
export const GitBranchName = z.object({ name: z.string().min(1).max(250) });

export const GitCommitInfo = z.object({
  sha: z.string(),
  authorName: z.string(),
  authorEmail: z.string(),
  time: z.number(),
  subject: z.string(),
});
export type GitCommitInfo = z.infer<typeof GitCommitInfo>;
export const GitLog = z.object({ commits: z.array(GitCommitInfo) });
export const GitLogQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });

export const GitCommitFile = z.object({
  status: z.string(),
  path: z.string(),
  origPath: z.string().optional(),
});
export const GitCommitFiles = z.object({ files: z.array(GitCommitFile) });
export const GitShaParams = z.object({ id: z.string(), sha: z.string().regex(/^[0-9a-f]{7,64}$/) });

/** Result of fetch / pull / push: a short human message. */
export const GitNetworkResult = z.object({ ok: z.literal(true), message: z.string() });
