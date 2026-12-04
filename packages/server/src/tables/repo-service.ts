import { lstatSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { makeEvent, type MessageMeta } from '@junto/shared';
import { assertTableRoot, PathError } from '../fs/safe-path';
import { readUntrusted } from '../fs/untrusted';
import { gitPanel } from '../git/panel';
import { safeGit, safeGitOk, shortGitError } from '../git/safe-git';
import { parseGitHubUrl } from '@junto/shared';
import type { TableRow } from '../db/tables';
import type { Services } from '../services';

const CLONE_TIMEOUT_MS = 10 * 60_000;

/** Post a system message to a table and broadcast it. */
export function postSystem(
  svc: Services,
  tableId: string,
  body: string,
  meta: MessageMeta | null = null,
) {
  const message = svc.messages.create({ tableId, kind: 'system', body, meta });
  svc.hub.broadcast(makeEvent('message.created', { message }, tableId));
  return message;
}

export interface RepoService {
  /** Create the table row, its folder and its repo. Cloning continues in the background. */
  createTable(
    name: string,
    userId: string,
    cloneUrl: { url: string; label: string } | null,
  ): Promise<TableRow>;
  /** `.junto/config.yaml` says `docker: required` (SPEC F11). */
  needsDocker(root: string): Promise<boolean>;
  /** ADR 0048: a remote was saved; if the table's repo is still blank, bring the remote in. */
  adoptRemote(tableId: string, userId: string): Promise<void>;
}

const noAccess = (token: unknown) =>
  token
    ? "the repo doesn't exist or your GitHub account has no access to it."
    : "the repo doesn't exist or is private. Connect GitHub to clone private repos.";

export function createRepoService(
  svc: Services,
  hooks: { onReady: (table: TableRow) => Promise<void> },
): RepoService {
  const { workspaceDir } = svc.config;

  const folderTaken = (slug: string) => {
    try {
      lstatSync(path.join(workspaceDir, slug));
      return true;
    } catch {
      return false;
    }
  };

  /** mkdir WITHOUT recursive: fails with EEXIST if anything is there, even a planted symlink. */
  async function makeFolder(slug: string): Promise<void> {
    const wsReal = await fs.realpath(workspaceDir);
    try {
      await fs.mkdir(path.join(wsReal, slug), { mode: 0o755 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST')
        throw new PathError(`a folder named ${slug} already exists`, 409);
      throw e;
    }
  }

  async function clone(table: TableRow, url: string, label: string): Promise<void> {
    // There's a tiny race between mkdir and the clone (an AI would have to swap the new folder
    // for a symlink within milliseconds, on purpose). Accepted and documented (PLAN step 3.3);
    // the clone below writes only inside the folder git itself opened.
    try {
      const root = await assertTableRoot(workspaceDir, table.slug);
      // The creator's GitHub token (if connected) so private repos work (PLAN step 4.7).
      const token = await svc.github.token(table.created_by).catch(() => null);
      const r = await safeGit(['clone', '--no-recurse-submodules', '--template=', '--', url, '.'], {
        cwd: root,
        timeoutMs: CLONE_TIMEOUT_MS,
        env: token ? { GIT_ASKPASS: svc.config.askpassPath, JUNTO_GIT_TOKEN: token } : {},
      });
      if (r.code !== 0) {
        // GitHub asks for credentials for repos that don't exist or are private.
        const needsAuth =
          /askpass|could not read Username|terminal prompts disabled|Authentication failed/i.test(
            r.stderr,
          );
        throw new Error(needsAuth ? noAccess(token) : shortGitError(r));
      }
      svc.tables.setRepoStatus(table.id, 'ready');
      postSystem(svc, table.id, `Cloned ${label}.`);
      await hooks.onReady({ ...table, repo_status: 'ready' });
    } catch (e) {
      svc.tables.setRepoStatus(table.id, 'error');
      const reason = e instanceof Error ? e.message : String(e);
      postSystem(svc, table.id, `Clone failed: ${reason.slice(0, 300)}`);
    }
  }

  return {
    /** Create the table row, its folder and its repo. Cloning continues in the background. */
    async createTable(
      name: string,
      userId: string,
      cloneUrl: { url: string; label: string } | null,
    ): Promise<TableRow> {
      const table = svc.tables.create(name, userId, {
        isTaken: folderTaken,
        repoStatus: cloneUrl ? 'cloning' : 'ready',
        remoteUrl: cloneUrl?.url ?? null,
      });
      try {
        await makeFolder(table.slug);
      } catch (e) {
        svc.tables.remove(table.id);
        throw e;
      }
      if (cloneUrl) {
        postSystem(svc, table.id, `Cloning ${cloneUrl.label}…`);
        void clone(table, cloneUrl.url, cloneUrl.label);
      } else {
        const root = await assertTableRoot(workspaceDir, table.slug);
        await safeGitOk(['init', '-b', table.default_branch ?? 'main', '--template='], {
          cwd: root,
          timeoutMs: 30_000,
        });
        await hooks.onReady(table);
      }
      return table;
    },

    async adoptRemote(tableId: string, userId: string): Promise<void> {
      const table = svc.tables.get(tableId);
      const gh = table?.remote_url ? parseGitHubUrl(table.remote_url) : null;
      if (!table || !gh || table.repo_status !== 'ready' || table.archived) return;
      const label = `github.com/${gh.owner}/${gh.repo}`;
      const root = await assertTableRoot(workspaceDir, table.slug);
      const panel = gitPanel(root);
      if (!(await panel.blank())) return; // has commits: Fetch/Pull/Push simply use the new remote
      const token = await svc.github.token(userId).catch(() => null);
      const creds = token ? { token, askpass: svc.config.askpassPath } : null;
      postSystem(svc, table.id, `Cloning ${label}…`);
      // Quiet while the files arrive; tableReady takes a silent baseline and restarts the watcher.
      await svc.watchers.stop(table.id);
      let cloned = false;
      try {
        const done = await panel.adopt(gh.url, creds).catch((e: unknown) => {
          const status = (e as { statusCode?: number }).statusCode;
          throw new Error(
            status === 401 ? noAccess(token) : e instanceof Error ? e.message : String(e),
          );
        });
        if (done === null) {
          postSystem(svc, table.id, `Clone skipped: someone committed here meanwhile.`);
          return;
        }
        if (done.branch === null) {
          postSystem(svc, table.id, `${label} is empty: push to it from the git panel.`);
          return;
        }
        svc.tables.update(table.id, { defaultBranch: done.branch });
        postSystem(svc, table.id, `Cloned ${label} (${done.branch}).`);
        cloned = true;
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        postSystem(svc, table.id, `Clone failed: ${reason.slice(0, 300)}`);
      } finally {
        const now = svc.tables.get(table.id);
        // Cloned: like a new table (baseline, Docker check, auto setup). Otherwise just watch again.
        if (now && cloned) await hooks.onReady(now);
        else if (now && svc.watchEnabled && !now.archived) await svc.watchers.start(now.id, root);
      }
    },

    /** `.junto/config.yaml` says `docker: required` (SPEC F11). Read as untrusted text. */
    async needsDocker(root: string): Promise<boolean> {
      const text = await readUntrusted(root, '.junto/config.yaml', 64 * 1024);
      return text !== null && /^docker:\s*["']?required["']?\s*(#.*)?$/m.test(text);
    },
  };
}
