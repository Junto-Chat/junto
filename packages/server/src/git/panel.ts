import type { GitBranches, GitCommitInfo, GitDiff, GitStatus } from '@junto/shared';
import { LIMITS } from '@junto/shared';
import { deleteSafe, readFileSafe } from '../fs/safe-fs';
import { cleanRel, resolveInside } from '../fs/safe-path';
import { HttpError } from '../http-errors';
import { GitError, tableGit, shortGitError, type GitResult } from './safe-git';
import { parseNameStatusZ, parseStatusV2 } from './status-parse';
import { scrubSecrets } from '../secrets/scrub';

const BINARY_SNIFF = 8 * 1024;
const NETWORK_TIMEOUT_MS = 5 * 60_000;

const isBinary = (s: string) => s.slice(0, BINARY_SNIFF).includes('\0');

/** Validate client paths against the table (no traversal, no symlink escapes) and return them clean. */
async function checkPaths(root: string, paths: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const p of paths) {
    await resolveInside(root, p);
    out.push(cleanRel(p));
  }
  return out;
}

export type Author = { name: string; email: string };
export type Credentials = { token: string; askpass: string };

/** The git panel's operations on one table repo (SPEC F6, PLAN steps 4.5–4.7). */
export function gitPanel(root: string, testOpts: { protocols?: string } = {}) {
  const g = tableGit(root);
  const net = testOpts.protocols ? { protocols: testOpts.protocols } : {};

  async function hasHead(): Promise<boolean> {
    return (await g.run(['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0;
  }

  /** File contents at a revision (`HEAD:path`, `:path` for the index), or '' if absent. */
  async function blob(spec: string): Promise<string | null> {
    const r = await g.run(['cat-file', 'blob', spec], { maxOutputBytes: LIMITS.fileBytes + 1 });
    if (r.code !== 0) return '';
    return Buffer.byteLength(r.stdout) > LIMITS.fileBytes ? null : r.stdout;
  }

  function twoTexts(original: string | null, modified: string | null): GitDiff {
    if (original === null || modified === null) return { kind: 'tooLarge' };
    if (isBinary(original) || isBinary(modified)) return { kind: 'binary' };
    return { kind: 'text', original, modified };
  }

  async function currentBranch(): Promise<string> {
    const s = parseStatusV2(
      (await g.ok(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=no'])).stdout,
    );
    if (!s.head) throw new HttpError(409, 'HEAD is detached: switch to a branch first.');
    return s.head;
  }

  function networkEnv(creds: Credentials): Record<string, string> {
    // The token exists only in this child's environment (ADR 0009).
    return { GIT_ASKPASS: creds.askpass, JUNTO_GIT_TOKEN: creds.token };
  }

  function networkError(r: GitResult): HttpError {
    const err = r.stderr;
    // 401: the token itself was refused (revoked, or GitHub's per-app token limit pushed it out): reconnect.
    if (/Authentication failed|could not read Username|invalid credentials|\b401\b/i.test(err)) {
      return new HttpError(
        401,
        'GitHub refused the sign-in (the token was revoked or replaced). Reconnect GitHub.',
      );
    }
    // 403: the token works but this account may not do this here (no push access, org rules, branch rules).
    if (/\b403\b|Permission to .* denied|denied to /i.test(err)) {
      return new HttpError(
        403,
        `GitHub denied access for your account: ${scrubSecrets(shortGitError(r)).slice(0, 300)}`,
      );
    }
    if (/not found|Repository not found/i.test(err)) {
      return new HttpError(404, 'Repo not found, or your GitHub account has no access to it.');
    }
    return new HttpError(502, shortGitError(r));
  }

  return {
    async status(): Promise<GitStatus> {
      const r = await g.ok(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all']);
      const s = parseStatusV2(r.stdout);
      let ahead = 0;
      let behind = 0;
      let remoteBranch: string | null = null;
      if (s.head && s.oid) {
        const ref = `refs/remotes/origin/${s.head}`;
        if ((await g.run(['rev-parse', '--verify', '--quiet', ref])).code === 0) {
          remoteBranch = `origin/${s.head}`;
          const c = await g.run(['rev-list', '--left-right', '--count', `HEAD...${ref}`]);
          const [a, b] = c.stdout.trim().split(/\s+/).map(Number);
          ahead = a ?? 0;
          behind = b ?? 0;
        }
      }
      return {
        branch: s.head,
        detached: s.detached,
        initial: s.oid === null,
        remoteBranch,
        ahead,
        behind,
        files: s.files,
      };
    },

    /** Unstaged: HEAD vs working file. Staged: HEAD vs index. */
    async diff(rel: string, staged: boolean): Promise<GitDiff> {
      const [p] = await checkPaths(root, [rel]);
      const original = (await hasHead()) ? await blob(`HEAD:${p}`) : '';
      if (staged) return twoTexts(original, await blob(`:${p}`));
      let modified: string | null;
      try {
        const f = await readFileSafe(root, p!);
        if (f.kind === 'binary') return { kind: 'binary' };
        modified = f.kind === 'tooLarge' ? null : f.content;
      } catch {
        modified = ''; // deleted in the working tree
      }
      return twoTexts(original, modified);
    },

    async stage(paths: string[]): Promise<void> {
      await g.ok(['add', '--', ...(await checkPaths(root, paths))]);
    },

    async unstage(paths: string[]): Promise<void> {
      const clean = await checkPaths(root, paths);
      if (await hasHead()) await g.ok(['restore', '--staged', '--', ...clean]);
      else await g.ok(['rm', '--cached', '-r', '-q', '--', ...clean]);
    },

    /** Tracked: restore from the index. Untracked: delete through the safe file layer. */
    async discard(rel: string): Promise<void> {
      const [p] = await checkPaths(root, [rel]);
      const tracked = (await g.run(['ls-files', '--error-unmatch', '--', p!])).code === 0;
      if (tracked) await g.ok(['restore', '--worktree', '--', p!]);
      else await deleteSafe(root, p!);
    },

    /** The author AND committer are the human who clicked (SPEC F6). */
    async commit(message: string, author: Author): Promise<string> {
      if ((await g.run(['diff', '--cached', '--quiet', '--no-ext-diff'])).code === 0) {
        throw new HttpError(400, 'Nothing is staged. Stage some changes first.');
      }
      await g.ok(['commit', '--no-verify', '-F', '-'], {
        input: message,
        env: {
          GIT_AUTHOR_NAME: author.name,
          GIT_AUTHOR_EMAIL: author.email,
          GIT_COMMITTER_NAME: author.name,
          GIT_COMMITTER_EMAIL: author.email,
        },
      });
      return (await g.ok(['rev-parse', 'HEAD'])).stdout.trim();
    },

    async branches(): Promise<GitBranches> {
      const r = await g.ok([
        'for-each-ref',
        '--format=%(refname)%00%(objectname)',
        'refs/heads',
        'refs/remotes/origin',
      ]);
      const local = new Map<string, string>();
      const remote = new Map<string, string>();
      for (const line of r.stdout.split('\n')) {
        const [ref, sha] = line.split('\0');
        if (!ref || !sha) continue;
        if (ref.startsWith('refs/heads/')) local.set(ref.slice(11), sha);
        else if (ref.startsWith('refs/remotes/origin/') && ref !== 'refs/remotes/origin/HEAD')
          remote.set(ref.slice(20), sha);
      }
      const s = parseStatusV2(
        (await g.ok(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=no'])).stdout,
      );
      const branches = [
        ...[...local].map(([name, sha]) => ({ name, sha, remoteOnly: false })),
        ...[...remote]
          .filter(([name]) => !local.has(name))
          .map(([name, sha]) => ({ name, sha, remoteOnly: true })),
      ].sort((a, b) => a.name.localeCompare(b.name));
      return { current: s.head, branches };
    },

    async createBranch(name: string): Promise<void> {
      if (
        name.startsWith('-') ||
        (await g.run(['check-ref-format', '--branch', name])).code !== 0
      ) {
        throw new HttpError(400, `"${name}" isn't a valid branch name.`);
      }
      await g.ok(['branch', name]);
    },

    async checkout(name: string): Promise<void> {
      if (
        name.startsWith('-') ||
        (await g.run(['check-ref-format', '--branch', name])).code !== 0
      ) {
        throw new HttpError(400, `"${name}" isn't a valid branch name.`);
      }
      const local =
        (await g.run(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).code === 0;
      const r = local
        ? await g.run(['switch', name])
        : // Remote-only: start from origin/<name>. No upstream config needed: ahead/behind is
          // computed against refs/remotes/origin/<name> directly, and network ops use the DB URL.
          await g.run(['switch', '--no-track', '-c', name, `refs/remotes/origin/${name}`]);
      if (r.code !== 0) throw new HttpError(409, shortGitError(r));
    },

    async log(limit: number): Promise<GitCommitInfo[]> {
      if (!(await hasHead())) return [];
      const r = await g.ok([
        'log',
        '-n',
        String(limit),
        '--no-ext-diff',
        '--format=%H%x1f%an%x1f%ae%x1f%at%x1f%s%x1e',
      ]);
      return r.stdout
        .split('\x1e')
        .map((rec) => rec.trim())
        .filter(Boolean)
        .map((rec) => {
          const [sha, authorName, authorEmail, at, subject] = rec.split('\x1f');
          return {
            sha: sha!,
            authorName: authorName ?? '',
            authorEmail: authorEmail ?? '',
            time: Number(at) * 1000,
            subject: subject ?? '',
          };
        });
    },

    async commitFiles(sha: string) {
      const r = await g.run([
        'diff-tree',
        '-r',
        '--root',
        '--no-commit-id',
        '--name-status',
        '--no-ext-diff',
        '-z',
        sha,
      ]);
      if (r.code !== 0) throw new HttpError(404, 'commit not found');
      return parseNameStatusZ(r.stdout);
    },

    async commitDiff(sha: string, rel: string, from?: string): Promise<GitDiff> {
      const [p, origP] = await checkPaths(root, from ? [rel, from] : [rel]);
      const hasParent = (await g.run(['rev-parse', '--verify', '--quiet', `${sha}^`])).code === 0;
      const original = hasParent ? await blob(`${sha}^:${origP ?? p}`) : '';
      return twoTexts(original, await blob(`${sha}:${p}`));
    },

    // ---- network (the clicking user's token; URL from the DB, never .git/config) ----
    async fetch(url: string, creds: Credentials): Promise<string> {
      const r = await g.run(
        ['fetch', '--prune', '--no-tags', url, '+refs/heads/*:refs/remotes/origin/*'],
        {
          env: networkEnv(creds),
          timeoutMs: NETWORK_TIMEOUT_MS,
          ...net,
        },
      );
      if (r.code !== 0) throw networkError(r);
      return 'Fetched.';
    },

    /**
     * ADR 0048: a blank table (no commits yet) adopts the remote saved for it, like a clone: fetch,
     * then check out the remote's default branch. Returns null if the repo already has commits, and
     * `{ branch: null }` if the remote has no branches. Untracked files stay; checkout refuses to
     * overwrite one, and that error is thrown as is. `creds` null: public repos only.
     */
    /** No commits yet (a table created with an empty repo). */
    blank: async () => !(await hasHead()),

    async adopt(url: string, creds: Credentials | null): Promise<{ branch: string | null } | null> {
      if (await hasHead()) return null;
      const env = creds ? networkEnv(creds) : {};
      const opts = { env, timeoutMs: NETWORK_TIMEOUT_MS, ...net };
      const f = await g.run(
        ['fetch', '--prune', '--no-tags', url, '+refs/heads/*:refs/remotes/origin/*'],
        opts,
      );
      if (f.code !== 0) throw networkError(f);
      const heads = (await g.run(['ls-remote', '--symref', url, 'HEAD'], opts)).stdout;
      const named = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(heads)?.[1];
      const have = (b: string) =>
        g
          .run(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b}`])
          .then((r) => r.code === 0);
      let branch: string | null = named && (await have(named)) ? named : null;
      if (!branch) {
        const list = (
          await g.run(['for-each-ref', '--format=%(refname:strip=3)', 'refs/remotes/origin'])
        ).stdout
          .split('\n')
          .filter((b) => b && b !== 'HEAD');
        branch = ['main', 'master'].find((b) => list.includes(b)) ?? list[0] ?? null;
      }
      if (!branch) return { branch: null };
      if (await hasHead()) return null; // someone committed meanwhile
      const c = await g.run([
        'switch',
        '--no-track',
        '-C',
        branch,
        `refs/remotes/origin/${branch}`,
      ]);
      if (c.code !== 0) throw new HttpError(409, shortGitError(c));
      return { branch };
    },

    /** Pull = fetch + fast-forward only (ADR 0011). */
    async pull(url: string, creds: Credentials): Promise<string> {
      const branch = await currentBranch();
      await this.fetch(url, creds);
      const ref = `refs/remotes/origin/${branch}`;
      if ((await g.run(['rev-parse', '--verify', '--quiet', ref])).code !== 0) {
        return `origin has no branch "${branch}" yet. Push to create it.`;
      }
      const r = await g.run(['merge', '--ff-only', '--no-edit', ref]);
      if (r.code !== 0) {
        if (/Not possible to fast-forward|diverging|non-fast-forward/i.test(r.stderr)) {
          throw new HttpError(
            409,
            `Your branch and origin/${branch} have both changed. Ask your AI to merge origin/${branch} (already fetched), then Push.`,
          );
        }
        throw new HttpError(409, shortGitError(r));
      }
      return /Already up to date/i.test(r.stdout)
        ? 'Already up to date.'
        : `Pulled origin/${branch}.`;
    },

    /** The checked-out branch (for the AI broker's default push target, ADR 0028). */
    currentBranch,

    /**
     * Push one local branch (AI broker, ADR 0028): `refs/heads/<b>` to the same name, so it works for a
     * branch checked out in a worktree too. The name is validated by the caller (BrokerBranch).
     */
    async pushBranch(url: string, creds: Credentials, branch: string): Promise<string> {
      const ref = `refs/heads/${branch}`;
      if ((await g.run(['rev-parse', '--verify', '--quiet', ref])).code !== 0) {
        throw new HttpError(400, `No local branch "${branch}".`);
      }
      const r = await g.run(['push', '--porcelain', url, `${ref}:${ref}`], {
        env: networkEnv(creds),
        timeoutMs: NETWORK_TIMEOUT_MS,
        ...net,
      });
      if (r.code !== 0) {
        if (/rejected|non-fast-forward|fetch first/i.test(r.stdout + r.stderr)) {
          throw new HttpError(
            409,
            `Remote ${branch} has new commits: pull or merge origin/${branch} first.`,
          );
        }
        throw networkError(r);
      }
      await g.run(['update-ref', `refs/remotes/origin/${branch}`, ref]);
      return `Pushed ${branch}.`;
    },

    async push(url: string, creds: Credentials): Promise<string> {
      const branch = await currentBranch();
      if (!(await hasHead())) throw new HttpError(400, 'Nothing to push: make a commit first.');
      const r = await g.run(['push', '--porcelain', url, `HEAD:refs/heads/${branch}`], {
        env: networkEnv(creds),
        timeoutMs: NETWORK_TIMEOUT_MS,
        ...net,
      });
      if (r.code !== 0) {
        if (/rejected|non-fast-forward|fetch first/i.test(r.stdout + r.stderr)) {
          throw new HttpError(409, 'Remote has new commits: Pull first.');
        }
        throw networkError(r);
      }
      // Keep ahead/behind right without another fetch.
      await g.run(['update-ref', `refs/remotes/origin/${branch}`, 'HEAD']);
      return `Pushed ${branch}.`;
    },
  };
}

export { GitError };
