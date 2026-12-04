import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { scrubSecrets } from '../secrets/scrub';

/**
 * The only way the app runs git (CLAUDE.md, SPEC §9.2, PLAN steps 3.2/4.3). The repos live in
 * /workspace and are controlled by the AIs, so app-side git must never run anything they planted:
 *   - no shell: execFile-style argv, never a command string
 *   - minimal environment: nothing from the server's env leaks in (tokens, HOME, PATH tricks)
 *   - no system/global config, no prompts, no optional locks
 *   - hooks off and every config key that can run a program overridden with -c
 *   - only https as a transport
 * M4 adds the repo-config allow-list and per-command credentials.
 */
export const SAFE_CONFIG: readonly string[] = [
  'core.hooksPath=/dev/null',
  'core.fsmonitor=false',
  'core.untrackedCache=false',
  'core.sshCommand=false',
  'core.pager=cat',
  'core.editor=false',
  'core.askPass=',
  'core.gitProxy=',
  'core.alternateRefsCommand=',
  'credential.helper=',
  'diff.external=',
  'gpg.program=false',
  'gpg.ssh.program=false',
  'commit.gpgSign=false',
  'tag.gpgSign=false',
  'protocol.allow=never',
  'protocol.https.allow=always',
  'http.sslVerify=true',
  'http.proxy=',
  'http.followRedirects=initial',
  'submodule.recurse=false',
  'init.templateDir=',
  'safe.bareRepository=explicit',
];

const BASE_ENV: Record<string, string> = {
  PATH: '/usr/local/bin:/usr/bin:/bin',
  HOME: '/nonexistent',
  LANG: 'C.UTF-8',
  LC_ALL: 'C.UTF-8',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: '/bin/false',
  SSH_ASKPASS: '/bin/false',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_PAGER: 'cat',
  GIT_EDITOR: 'false',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_SSH_COMMAND: 'false',
  PAGER: 'cat',
};

export type GitOptions = {
  cwd: string;
  /** Allowed transports (GIT_ALLOW_PROTOCOL). Always https in the app; tests may add file. */
  protocols?: string;
  /** Explicit repo location. Omit only for clone/init, which create one. */
  gitDir?: string;
  workTree?: string;
  input?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  /** Extra env (M4: askpass for the clicking user's token). Never logged. */
  env?: Record<string, string>;
};

export type GitResult = {
  code: number;
  stdout: string;
  /** The same output as bytes (binary-safe, e.g. cat-file of an image). */
  stdoutBuf: Buffer;
  stderr: string;
  timedOut: boolean;
};

export class GitError extends Error {
  readonly statusCode = 409;
  constructor(
    message: string,
    readonly result: GitResult,
  ) {
    super(message);
  }
}

export function gitArgv(
  args: string[],
  opts: Pick<GitOptions, 'gitDir' | 'workTree' | 'protocols'>,
): string[] {
  const argv: string[] = [];
  for (const c of SAFE_CONFIG) argv.push('-c', c);
  // Tests only: local bare repos as remotes. The app always uses the https default.
  if (opts.protocols?.split(':').includes('file')) argv.push('-c', 'protocol.file.allow=always');
  if (opts.gitDir) argv.push(`--git-dir=${opts.gitDir}`);
  if (opts.workTree) argv.push(`--work-tree=${opts.workTree}`);
  return [...argv, ...args];
}

export function safeGit(args: string[], opts: GitOptions): Promise<GitResult> {
  const max = opts.maxOutputBytes ?? 32 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const child = spawn('git', gitArgv(args, opts), {
      cwd: opts.cwd,
      // Never process.env: it would leak the server's environment and git honours GIT_* in it.
      env: {
        ...BASE_ENV,
        GIT_ALLOW_PROTOCOL: opts.protocols ?? 'https',
        GIT_CEILING_DIRECTORIES: path.dirname(opts.cwd),
        ...opts.env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, opts.timeoutMs ?? 60_000);
    child.stdout.on('data', (d: Buffer) => {
      outBytes += d.length;
      if (outBytes <= max) out.push(d);
    });
    child.stderr.on('data', (d: Buffer) => {
      if (Buffer.concat(err).length < 64 * 1024) err.push(d);
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const stdoutBuf = Buffer.concat(out);
      resolve({
        code: code ?? -1,
        stdout: stdoutBuf.toString('utf8'),
        stdoutBuf,
        // Scrubbed before anything can log or return it.
        stderr: scrubSecrets(Buffer.concat(err).toString('utf8')),
        timedOut,
      });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(opts.input ?? '');
  });
}

/** Like safeGit, but throws GitError on a non-zero exit. */
export async function safeGitOk(args: string[], opts: GitOptions): Promise<GitResult> {
  const r = await safeGit(args, opts);
  if (r.code !== 0) throw new GitError(shortGitError(r), r);
  return r;
}

/** The last meaningful line of git's stderr, for showing in chat. */
export function shortGitError(r: GitResult): string {
  if (r.timedOut) return 'timed out';
  const lines = r.stderr
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('hint:'));
  return (lines.find((l) => /^(fatal|error):/.test(l)) ?? lines.at(-1) ?? `exit ${r.code}`).slice(
    0,
    300,
  );
}

// ---- Layer 1: the repo guard (ADR 0009) -----------------------------------------------

/** Repo config keys the app accepts. Anything else (filters, textconv, worktree, insteadOf,
 *  include, proxies, …) makes the panel refuse until it's unset. Compared lowercased. */
const ALLOWED_CONFIG: RegExp[] = [
  /^core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol|quotepath)$/,
  /^remote\.[^.]+(\.[^.]+)*\.(url|fetch|pushurl)$/,
  /^branch\.[^\n]+\.(remote|merge|rebase)$/,
  /^user\.(name|email)$/,
  /^init\.defaultbranch$/,
  /^pull\.(rebase|ff)$/,
  /^push\.autosetupremote$/,
  /^fetch\.prune$/,
  /^submodule\.[^\n]+\.(url|active)$/,
  /^lfs\.repositoryformatversion$/,
  /^advice\.[a-z0-9]+$/,
  /^color\.[a-z0-9.]+$/,
  /^gc\.[a-z0-9.]+$/,
  /^extensions\.objectformat$/,
];

export class RepoRefused extends Error {
  readonly statusCode = 409;
}

export function disallowedConfigKeys(listNull: string): string[] {
  const bad = new Set<string>();
  for (const entry of listNull.split('\0')) {
    if (!entry) continue;
    const key = entry.split('\n', 1)[0]!.toLowerCase();
    if (!ALLOWED_CONFIG.some((re) => re.test(key))) bad.add(key);
  }
  return [...bad];
}

async function walkGitDir(dir: string, rel = ''): Promise<void> {
  for (const d of await fs.readdir(dir, { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${d.name}` : d.name;
    if (d.isSymbolicLink()) throw new RepoRefused(`.git/${relPath} is a symlink`);
    if (d.isDirectory() && !(rel === 'objects' && d.name !== 'info')) {
      await walkGitDir(path.join(dir, d.name), relPath);
    }
  }
}

/**
 * `.git` must be a real directory inside the table (not a symlink, not a `gitdir:` file),
 * contain no symlinks, no commondir/config.worktree/alternates, and only allow-listed config.
 */
export async function assertRepoDir(rootReal: string): Promise<string> {
  const gitDir = path.join(rootReal, '.git');
  const st = await fs.lstat(gitDir).catch(() => null);
  if (!st?.isDirectory()) throw new RepoRefused('.git is missing or not a real directory');
  if ((await fs.realpath(gitDir)) !== gitDir) throw new RepoRefused('.git moved');
  for (const f of [
    'commondir',
    'config.worktree',
    'objects/info/alternates',
    'objects/info/http-alternates',
  ]) {
    if (await fs.lstat(path.join(gitDir, f)).catch(() => null))
      throw new RepoRefused(`.git/${f} is not allowed`);
  }
  await walkGitDir(gitDir);
  const cfg = path.join(gitDir, 'config');
  if (await fs.lstat(cfg).catch(() => null)) {
    // Reading a config file as data runs nothing (and --file doesn't follow include.path).
    const r = await safeGit(['config', '--file', cfg, '--list', '--null'], {
      cwd: rootReal,
      timeoutMs: 10_000,
    });
    if (r.code !== 0) throw new RepoRefused(`can't read .git/config: ${shortGitError(r)}`);
    const bad = disallowedConfigKeys(r.stdout);
    if (bad.length > 0) {
      throw new RepoRefused(
        `This repo has git config the app won't run with: ${bad.join(', ')}. ` +
          `Remove it (over SSH: ${bad.map((k) => `git config --unset-all ${k}`).join('; ')}).`,
      );
    }
  }
  return gitDir;
}

const guardCache = new Map<string, number>();
const GUARD_CACHE_MS = 2_000;

async function guarded(rootReal: string): Promise<void> {
  const ok = guardCache.get(rootReal);
  if (ok && Date.now() - ok < GUARD_CACHE_MS) return;
  guardCache.delete(rootReal);
  await assertRepoDir(rootReal);
  guardCache.set(rootReal, Date.now());
}

/** Forget a cached "clean" result (after the app itself changed .git, or in tests). */
export function forgetRepoGuard(rootReal?: string): void {
  if (rootReal) guardCache.delete(rootReal);
  else guardCache.clear();
}

const LOCKED = /index\.lock': File exists|Unable to create '.*\.lock'/;
const LOCK_RETRIES_MS = [200, 400, 600, 800, 1000];

/** Table repo helpers. Every call runs the guard first. */
export function tableGit(rootReal: string) {
  const base = { cwd: rootReal, gitDir: path.join(rootReal, '.git'), workTree: rootReal };
  async function run(args: string[], extra: Partial<GitOptions> = {}): Promise<GitResult> {
    await guarded(rootReal);
    let r = await safeGit(args, { timeoutMs: 30_000, ...base, ...extra });
    // F6: the app and an AI may run git at once. Retry briefly; NEVER delete a lock file.
    for (const wait of LOCK_RETRIES_MS) {
      if (r.code === 0 || !LOCKED.test(r.stderr)) break;
      await new Promise((res) => setTimeout(res, wait));
      r = await safeGit(args, { timeoutMs: 30_000, ...base, ...extra });
    }
    if (r.code !== 0 && LOCKED.test(r.stderr)) {
      throw new GitError(
        'Another git command is running in this repo (probably an AI). Try again in a moment.',
        r,
      );
    }
    return r;
  }
  return {
    run,
    async ok(args: string[], extra: Partial<GitOptions> = {}): Promise<GitResult> {
      const r = await run(args, extra);
      if (r.code !== 0) throw new GitError(shortGitError(r), r);
      return r;
    },
    /** Which of these names (relative to the table) are ignored by .gitignore. */
    async ignored(paths: string[]): Promise<Set<string>> {
      if (paths.length === 0) return new Set();
      try {
        await guarded(rootReal);
      } catch {
        return new Set();
      }
      const r = await safeGit(
        ['-c', 'core.excludesFile=/dev/null', 'check-ignore', '-z', '--stdin'],
        {
          ...base,
          input: paths.join('\0') + '\0',
          timeoutMs: 10_000,
        },
      );
      // exit 1 = nothing ignored; anything else non-zero = treat as nothing ignored
      return new Set(r.code === 0 ? r.stdout.split('\0').filter(Boolean) : []);
    },
  };
}
export type TableGit = ReturnType<typeof tableGit>;
