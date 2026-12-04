import {
  ApiError,
  GitBranches,
  GitBranchName,
  GitCommitBody,
  GitCommitFiles,
  GitCommitResult,
  GitDiff,
  GitDiffQuery,
  GitLog,
  GitLogQuery,
  GitNetworkResult,
  GitPath,
  GitPaths,
  GitShaParams,
  GitStatus,
  makeEvent,
  OkResponse,
  parseGitHubUrl,
  TableIdParams,
} from '@junto/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { gitPanel, type Credentials } from '../git/panel';
import { badRequest, HttpError } from '../http-errors';
import type { Services } from '../services';
import { guardedRoot } from './files';

export function registerGitRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const panelFor = async (tableId: string) => gitPanel(await guardedRoot(svc, tableId));
  const changed = (tableId: string) =>
    svc.hub.broadcast(makeEvent('git.changed', { tableId }, tableId));
  const P = TableIdParams;

  /** The clicking user's token and the table's remote from the DB. */
  async function network(
    req: FastifyRequest,
    tableId: string,
  ): Promise<{ url: string; creds: Credentials }> {
    const table = svc.tables.get(tableId)!;
    const gh = table.remote_url ? parseGitHubUrl(table.remote_url) : null;
    if (!gh) throw badRequest('This table has no GitHub remote yet. Set it in the table settings.');
    const token = await svc.github.token(req.user!.id);
    if (!token) throw badRequest('Connect GitHub first (your account is used for this).');
    return { url: gh.url, creds: { token, askpass: svc.config.askpassPath } };
  }
  async function withReconnect<T>(req: FastifyRequest, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof HttpError && e.statusCode === 401)
        svc.github.markNeedsReconnect(req.user!.id);
      throw e;
    }
  }

  r.get(
    '/api/tables/:id/git/status',
    { schema: { params: P, response: { 200: GitStatus } } },
    async (req) => (await panelFor(req.params.id)).status(),
  );
  r.get(
    '/api/tables/:id/git/diff',
    { schema: { params: P, querystring: GitDiffQuery, response: { 200: GitDiff } } },
    async (req) =>
      (await panelFor(req.params.id)).diff(req.query.path, req.query.staged === 'true'),
  );
  r.post(
    '/api/tables/:id/git/stage',
    { schema: { params: P, body: GitPaths, response: { 200: OkResponse } } },
    async (req) => {
      await (await panelFor(req.params.id)).stage(req.body.paths);
      changed(req.params.id);
      return { ok: true as const };
    },
  );
  r.post(
    '/api/tables/:id/git/unstage',
    { schema: { params: P, body: GitPaths, response: { 200: OkResponse } } },
    async (req) => {
      await (await panelFor(req.params.id)).unstage(req.body.paths);
      changed(req.params.id);
      return { ok: true as const };
    },
  );
  r.post(
    '/api/tables/:id/git/discard',
    { schema: { params: P, body: GitPath, response: { 200: OkResponse } } },
    async (req) => {
      await (await panelFor(req.params.id)).discard(req.body.path);
      changed(req.params.id);
      return { ok: true as const };
    },
  );
  r.post(
    '/api/tables/:id/git/commit',
    {
      schema: { params: P, body: GitCommitBody, response: { 200: GitCommitResult, 400: ApiError } },
    },
    async (req) => {
      const u = req.user!;
      if (!u.git_email) throw badRequest('Set your git email in settings first.');
      const sha = await (
        await panelFor(req.params.id)
      ).commit(req.body.message, { name: u.git_name ?? u.display_name, email: u.git_email });
      changed(req.params.id);
      return { sha };
    },
  );
  r.get(
    '/api/tables/:id/git/branches',
    { schema: { params: P, response: { 200: GitBranches } } },
    async (req) => (await panelFor(req.params.id)).branches(),
  );
  r.post(
    '/api/tables/:id/git/branches',
    { schema: { params: P, body: GitBranchName, response: { 200: OkResponse } } },
    async (req) => {
      await (await panelFor(req.params.id)).createBranch(req.body.name);
      changed(req.params.id);
      return { ok: true as const };
    },
  );
  r.post(
    '/api/tables/:id/git/checkout',
    { schema: { params: P, body: GitBranchName, response: { 200: OkResponse } } },
    async (req) => {
      await (await panelFor(req.params.id)).checkout(req.body.name);
      changed(req.params.id);
      return { ok: true as const };
    },
  );
  r.get(
    '/api/tables/:id/git/log',
    { schema: { params: P, querystring: GitLogQuery, response: { 200: GitLog } } },
    async (req) => ({
      commits: await (await panelFor(req.params.id)).log(req.query.limit),
    }),
  );
  r.get(
    '/api/tables/:id/git/commits/:sha',
    { schema: { params: GitShaParams, response: { 200: GitCommitFiles } } },
    async (req) => ({
      files: await (await panelFor(req.params.id)).commitFiles(req.params.sha),
    }),
  );
  r.get(
    '/api/tables/:id/git/commits/:sha/diff',
    {
      schema: {
        params: GitShaParams,
        querystring: z.object({ path: z.string().min(1), from: z.string().min(1).optional() }),
        response: { 200: GitDiff },
      },
    },
    async (req) =>
      (await panelFor(req.params.id)).commitDiff(req.params.sha, req.query.path, req.query.from),
  );

  for (const op of ['fetch', 'pull', 'push'] as const) {
    r.post(
      `/api/tables/:id/git/${op}`,
      { schema: { params: P, response: { 200: GitNetworkResult } } },
      async (req) => {
        const panel = await panelFor(req.params.id);
        const { url, creds } = await network(req, req.params.id);
        const message = await withReconnect(req, () => panel[op](url, creds));
        changed(req.params.id);
        return { ok: true as const, message };
      },
    );
  }
}
