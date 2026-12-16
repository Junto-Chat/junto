import { z } from 'zod';
import { Ulid } from '../ids';

/**
 * AI git broker and per-table deploy hook (ADR 0028). The AI runs `junto git …` / `junto deploy` on its
 * owner's laptop; the CLI calls these routes, authenticated as the owner by tailscale serve.
 */

/** A branch name the guard, CLI and server all accept: no shell or git-option tricks. */
export const BrokerBranch = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, 'letters, digits, . _ / - only')
  .refine(
    (b) => !b.includes('..') && !b.includes('//') && !b.endsWith('/') && !b.endsWith('.lock'),
    {
      message: 'not a valid branch name',
    },
  );

/** POST /api/ai/git */
export const AiGitRequest = z.object({
  op: z.enum(['fetch', 'pull', 'push']),
  /** push only; default = the checkout's current branch. */
  branch: BrokerBranch.optional(),
  /** The turn asking (JUNTO_RUN_ID from the helper), so several running turns can be told apart. */
  runId: Ulid.optional(),
});

/** POST /api/ai/pull-request: from an already pushed branch into the table's default branch (ADR 0055). */
const PullTitle = z
  .string()
  .trim()
  .min(1, 'a pull request needs a title')
  .max(256)
  .regex(/^[^\r\n]*$/, 'the title must be one line');
const PullBody = z.string().max(60_000);
export const AiPullRequest = z.object({
  branch: BrokerBranch,
  title: PullTitle,
  body: PullBody.default(''),
  /** The turn asking, as for AiGitRequest. */
  runId: Ulid.optional(),
});
export type AiPullRequest = z.infer<typeof AiPullRequest>;

/** POST /api/ai/pull-request/edit: a new title, and body if given. With neither, shows the current text. */
export const AiPullRequestEdit = z
  .object({
    number: z.number().int().positive().max(999_999_999),
    title: PullTitle.optional(),
    body: PullBody.optional(),
    runId: Ulid.optional(),
  })
  .refine((r) => r.body === undefined || r.title !== undefined, 'a new body needs a title too');
export type AiPullRequestEdit = z.infer<typeof AiPullRequestEdit>;

/** POST /api/ai/deploy */
export const AiDeployRequest = z.object({ runId: Ulid.optional() });
export type AiGitRequest = z.infer<typeof AiGitRequest>;

/** Result of an AI git or deploy request: done now, or waiting for the owner in the chat. */
export const AiBrokerResult = z.object({
  status: z.enum(['done', 'pending']),
  message: z.string(),
});
export type AiBrokerResult = z.infer<typeof AiBrokerResult>;

export const ApprovalKind = z.enum(['push', 'deploy']);
/** queued: a deploy waiting for a push to the default branch to succeed (no card until then). */
export const ApprovalState = z.enum(['queued', 'pending', 'declined', 'running', 'done', 'failed']);
export type ApprovalState = z.infer<typeof ApprovalState>;

/** messages.meta.approval: the card the owner approves or declines. */
export const ApprovalMeta = z.object({
  id: Ulid,
  kind: ApprovalKind,
  /** Whose AI asked; only they can decide. */
  ownerId: Ulid,
  branch: z.string().max(100).optional(),
  state: ApprovalState,
  /** Untrusted-free summary of the outcome (git/HTTP result), plain text. */
  result: z.string().max(2000).optional(),
});
export type ApprovalMeta = z.infer<typeof ApprovalMeta>;

/** POST /api/approvals/:id */
export const ApprovalDecision = z.object({ approve: z.boolean() });
export const ApprovalIdParams = z.object({ id: Ulid });

/** GET /api/tables/:id/deploy. The URL is a secret: only the host gets it back (to see and edit it). */
export const DeployStatus = z.object({
  /** Whether `/deploy` does anything: a hook is set, or the table deploys by script. */
  configured: z.boolean(),
  /** ADR 0040: POST the webhook, or run a script in the workspace. */
  mode: z.enum(['hook', 'script']),
  /** The script, relative to the repo (script mode). */
  script: z.string(),
  /** Whether a webhook is saved (it's kept while the table uses a script). */
  hookSet: z.boolean(),
  insecure: z.boolean(),
  url: z.string().nullable().optional(),
});
export type DeployStatus = z.infer<typeof DeployStatus>;

/** PUT /api/tables/:id/deploy (host only). */
export const DeployConfig = z.object({
  url: z
    .string()
    .trim()
    .max(2000)
    .refine((u) => /^https?:\/\/[^\s/]+/.test(u), { message: 'must be an http(s) URL' }),
  insecure: z.boolean(),
});
export type DeployConfig = z.infer<typeof DeployConfig>;

/** A repo-relative script path: no leading slash, no `..`, plain characters (ADR 0040). */
export const DeployScriptPath = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(
    /^(?!\/)(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9._/-]+$/,
    'a path inside the repo, like .junto/deploy.sh',
  );

/** PUT /api/tables/:id/deploy/mode (host only). */
export const DeployModeConfig = z.object({
  mode: z.enum(['hook', 'script']),
  script: DeployScriptPath.optional(),
});
export type DeployModeConfig = z.infer<typeof DeployModeConfig>;
