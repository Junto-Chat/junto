// Setup runner (SPEC F11, ADR 0008). Runs as root in junto-workspace, kept alive by the entrypoint.
// The app asks for runs by dropping JSON files into the shared-volume mailbox; this process runs
// each table's .junto/setup.sh as dev, one at a time, and writes status.json + output.log back.
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export const WORKSPACE = '/workspace';
const SETUP = `${WORKSPACE}/.junto-runtime/setup`;
const REQUESTS = `${SETUP}/requests`;
const RUNS = `${SETUP}/runs`;
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const REASONS = new Set(['table-created', 'manual', 'container-start', 'down', 'deploy']);
// ADR 0040: what a deploy request may name (the app checks these too).
const COMMIT = /^[0-9a-f]{40,64}$/;
const BRANCH = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,250}$/;
const SCRIPT = /^(?!\/)(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9._/-]{1,200}$/;
/** ADR 0038: the tables whose setup runs by itself on container start, written by the app. */
const AUTO = `${SETUP}/auto.json`;
/** ADR 0038: the tmux sessions each table's setup created (root-owned, for `down`). */
const SESSIONS = `${SETUP}/sessions`;
export const MAX_REQUEST_BYTES = 4096;
export const MAX_OUTPUT_BYTES = 1024 * 1024;
const KEEP_RUNS_MS = 7 * 24 * 60 * 60 * 1000;

/** A ULID (time-sortable id), so runner-made ids look like the app's. */
export function ulid(now = Date.now()) {
  const A = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  let t = now;
  let time = '';
  for (let i = 0; i < 10; i++) {
    time = A[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const rnd = randomBytes(16);
  let rand = '';
  for (let i = 0; i < 16; i++) rand += A[(rnd[i] ?? 0) % 32];
  return time + rand;
}

/**
 * Validate a request written by the app.
 * @param {unknown} obj
 * @returns {Job | null}
 */
export function validateRequest(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const { id, table, reason, requestedBy, commit, branch, script } =
    /** @type {Record<string, unknown>} */ (obj);
  if (typeof id !== 'string' || !ULID.test(id)) return null;
  if (typeof table !== 'string' || !SLUG.test(table)) return null;
  if (typeof reason !== 'string' || !REASONS.has(reason)) return null;
  if (
    requestedBy !== undefined &&
    requestedBy !== null &&
    (typeof requestedBy !== 'string' || !ULID.test(requestedBy))
  )
    return null;
  if (reason === 'deploy') {
    if (typeof commit !== 'string' || !COMMIT.test(commit)) return null;
    if (typeof branch !== 'string' || !BRANCH.test(branch)) return null;
    if (typeof script !== 'string' || !SCRIPT.test(script)) return null;
    return {
      id,
      table,
      reason,
      requestedBy: requestedBy ?? null,
      deploy: { commit, branch, script },
    };
  }
  return { id, table, reason, requestedBy: requestedBy ?? null };
}

/** setup (any of its reasons), down or deploy. @param {{reason: string}} job */
const kind = (job) => (job.reason === 'down' || job.reason === 'deploy' ? job.reason : 'setup');

/**
 * FIFO. A second setup (or down) for a table already waiting is dropped. A `down` replaces a setup
 * still waiting for that table (ADR 0038). Deploys are never dropped: each was asked for (ADR 0040).
 */
export class Queue {
  /** @type {Job[]} */
  jobs = [];
  /** @param {Job} job */
  push(job) {
    if (job.reason === 'down')
      this.jobs = this.jobs.filter((j) => j.table !== job.table || kind(j) !== 'setup');
    if (
      job.reason !== 'deploy' &&
      this.jobs.some((j) => j.table === job.table && kind(j) === kind(job))
    )
      return false;
    this.jobs.push(job);
    return true;
  }
  shift() {
    return this.jobs.shift();
  }
  get size() {
    return this.jobs.length;
  }
}

/** Real table folders (no symlinks, no dot-folders) that have a regular .junto/setup.sh. */
export async function tablesWithSetup(workspace = WORKSPACE) {
  const out = [];
  for (const name of (await fs.readdir(workspace)).sort()) {
    if (!SLUG.test(name)) continue;
    const dir = path.join(workspace, name);
    const st = await fs.lstat(dir).catch(() => null);
    if (!st?.isDirectory()) continue;
    const junto = await fs.lstat(path.join(dir, '.junto')).catch(() => null);
    if (!junto?.isDirectory()) continue;
    const script = await fs.lstat(path.join(dir, '.junto', 'setup.sh')).catch(() => null);
    if (script?.isFile()) out.push(name);
  }
  return out;
}

/**
 * @typedef {{id: string, table: string, reason: string, requestedBy: string | null,
 *   deploy?: {commit: string, branch: string, script: string}}} Job
 */

/**
 * Shell code that loads a table's env files, later ones winning (ADR 0040): `.junto/env` (committed
 * defaults), `.junto/.env` (secrets for every script) and `.junto/<name>.env` (secrets for one script).
 * The table folder is in $JUNTO_TABLE_DIR.
 * @param {string} name setup, deploy or teardown
 */
export function envLoader(name) {
  return `set -a; for f in env .env ${name}.env; do [ ! -f "$JUNTO_TABLE_DIR/.junto/$f" ] || . "$JUNTO_TABLE_DIR/.junto/$f"; done; set +a`;
}

/**
 * Keep the secret env files out of git (ADR 0040), in the repo's own .git/info/exclude. Run as dev:
 * the repo is the AIs', so root never writes into it.
 */
const EXCLUDE_SECRETS = `[ -d .git ] || exit 0; mkdir -p .git/info; for p in /.junto/.env '/.junto/*.env'; do grep -qxF "$p" .git/info/exclude 2>/dev/null || printf '%s\n' "$p" >> .git/info/exclude; done`;

/**
 * ADR 0040: check the commit out in a worktree of its own (reused between deploys), then run the
 * script there, so the live folder's uncommitted edits never ship.
 */
const DEPLOY = `W="$HOME/.junto-deploys/$JUNTO_TABLE"
if [ -e "$W/.git" ] && git -C "$W" checkout -q -f --detach "$JUNTO_DEPLOY_COMMIT"; then
  git -C "$W" clean -q -fd
else
  rm -rf "$W"; git worktree prune; mkdir -p "$HOME/.junto-deploys"
  git worktree add -q --detach "$W" "$JUNTO_DEPLOY_COMMIT" || exit 1
fi
cd "$W" || exit 1
echo "Deploying $JUNTO_DEPLOY_BRANCH @ \${JUNTO_DEPLOY_COMMIT:0:7}: $JUNTO_DEPLOY_SCRIPT"
${envLoader('deploy')}
exec bash "$JUNTO_DEPLOY_SCRIPT"`;

/**
 * ADR 0038: the slugs in auto.json (written by the app). Missing or invalid: none, so setup only
 * runs on request.
 * @param {string} file
 */
export async function autoSetupTables(file = AUTO) {
  try {
    const st = await fs.lstat(file);
    if (!st.isFile() || st.size > 64 * 1024) return [];
    const { tables } = JSON.parse(await fs.readFile(file, 'utf8'));
    return Array.isArray(tables) ? tables.filter((t) => typeof t === 'string' && SLUG.test(t)) : [];
  } catch {
    return [];
  }
}

/**
 * Variables from a NUL-separated /proc/<pid>/environ.
 * @param {string} environ
 * @returns {Record<string, string>}
 */
export function parseEnviron(environ) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const kv of environ.split('\0')) {
    const i = kv.indexOf('=');
    if (i > 0) env[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return env;
}

/**
 * tmux as dev (the AIs' tmux server). Empty output when there's no server.
 * @param {string[]} args
 * @returns {Promise<string>}
 */
function tmux(args) {
  return new Promise((resolve) =>
    execFile('runuser', ['-u', 'dev', '--', 'tmux', ...args], { timeout: 5000 }, (err, out) =>
      resolve(err ? '' : String(out)),
    ),
  );
}

/** @param {string} table */
const sessionsFile = (table) => path.join(SESSIONS, `${table}.json`);

/** @param {string} table @returns {Promise<string[]>} */
async function recordedSessions(table) {
  try {
    const { sessions } = JSON.parse(await fs.readFile(sessionsFile(table), 'utf8'));
    return Array.isArray(sessions) ? sessions.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * After a setup run: remember the tmux sessions it created (created since it started), plus the
 * ones from earlier runs that still exist.
 * @param {string} table @param {number} since ms
 */
async function recordSessions(table, since) {
  const live = (await tmux(['list-sessions', '-F', '#{session_created} #{session_name}']))
    .split('\n')
    .map((l) => l.trim().split(' '))
    .filter((p) => p.length === 2)
    .map(([created, name]) => ({ created: Number(created) * 1000, name: name ?? '' }));
  const names = new Set(live.map((l) => l.name));
  const keep = (await recordedSessions(table)).filter((n) => names.has(n));
  const fresh = live.filter((l) => l.created >= since - 2000).map((l) => l.name);
  await fs.mkdir(SESSIONS, { recursive: true });
  await writeJson(sessionsFile(table), { sessions: [...new Set([...keep, ...fresh])] });
}

/**
 * Which processes belong to a table's setup: tagged JUNTO_TABLE=<table> (children inherit it), and,
 * when inside a tmux pane, only panes of a session that setup created. A tmux server started by
 * setup passes the tag to every later session, the AIs' own included, so the tag alone isn't
 * enough there. tmux servers themselves are never matched.
 * @param {string} table
 * @param {{pid: number, comm: string, env: Record<string, string>}[]} procs
 * @param {Map<string, string>} paneSession pane id (%N) to session name
 * @param {Set<string>} sessions the sessions setup created
 */
export function selectProcesses(table, procs, paneSession, sessions) {
  return procs.filter((p) => {
    if (p.env.JUNTO_TABLE !== table || p.comm.startsWith('tmux')) return false;
    const pane = p.env.TMUX_PANE;
    if (!pane) return true;
    const session = paneSession.get(pane);
    return session !== undefined && sessions.has(session);
  });
}

/**
 * @param {string} table
 * @returns {Promise<{pid: number, name: string}[]>}
 */
async function tableProcesses(table, proc = '/proc', self = process.pid) {
  const procs = [];
  for (const name of await fs.readdir(proc).catch(() => [])) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (pid === self || pid === 1) continue;
    const environ = await fs.readFile(path.join(proc, name, 'environ'), 'latin1').catch(() => '');
    if (!environ.includes(`JUNTO_TABLE=${table}`)) continue;
    const comm = (await fs.readFile(path.join(proc, name, 'comm'), 'utf8').catch(() => '')).trim();
    procs.push({ pid, comm, env: parseEnviron(environ) });
  }
  const paneSession = new Map(
    (await tmux(['list-panes', '-a', '-F', '#{pane_id} #{session_name}']))
      .split('\n')
      .map((l) => l.trim().split(' '))
      .filter((p) => p.length === 2)
      .map(([pane, session]) => [pane ?? '', session ?? '']),
  );
  const sessions = new Set(await recordedSessions(table));
  return selectProcesses(table, procs, paneSession, sessions).map((p) => ({
    pid: p.pid,
    name: p.comm || '?',
  }));
}

/**
 * `/down` (ADR 0038): run .junto/teardown.sh if there is one, then stop every process the setup
 * started for the table: SIGTERM, then SIGKILL whatever is left after 10 s.
 * @param {string} table @param {(s: string) => void} say @param {(cmd: string) => Promise<number>} teardown
 */
export async function bringDown(table, say, teardown, proc = '/proc') {
  let code = 0;
  const script = await fs
    .lstat(path.join(WORKSPACE, table, '.junto', 'teardown.sh'))
    .catch(() => null);
  if (script?.isFile()) {
    say('Running .junto/teardown.sh\n');
    code = await teardown('exec bash .junto/teardown.sh');
  }
  const found = await tableProcesses(table, proc);
  const sessions = await recordedSessions(table);
  if (found.length === 0 && sessions.length === 0) {
    say("No running services from this table's setup.\n");
    return code;
  }
  for (const p of found) {
    say(`Stopping ${p.name} (pid ${p.pid})\n`);
    try {
      process.kill(p.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  }
  const alive = (/** @type {number} */ pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  for (let i = 0; i < 20 && found.some((p) => alive(p.pid)); i++)
    await new Promise((r) => setTimeout(r, 500));
  for (const p of found.filter((p) => alive(p.pid))) {
    say(`Killing ${p.name} (pid ${p.pid}): it didn't stop in 10 s\n`);
    try {
      process.kill(p.pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
  for (const s of sessions) {
    say(`Closing tmux session ${s}\n`);
    await tmux(['kill-session', '-t', `=${s}`]);
  }
  await fs.rm(sessionsFile(table), { force: true });
  return code;
}

/** @param {string} file @param {unknown} value */
async function writeJson(file, value) {
  await fs.writeFile(`${file}.tmp`, JSON.stringify(value));
  await fs.rename(`${file}.tmp`, file);
}

/** @param {string} p */
async function chownDev(p) {
  await fs.chown(p, 1000, 1000).catch(() => {});
}

/**
 * Run one job: `timeout 30m runuser -u dev -- bash -lc '…' /workspace/<table>`.
 * @param {Job} job
 */
async function runJob(job) {
  const dir = path.join(RUNS, job.id);
  await fs.mkdir(dir, { recursive: true });
  const base = { id: job.id, table: job.table, reason: job.reason, requestedBy: job.requestedBy };
  const startedAt = Date.now();
  await writeJson(path.join(dir, 'status.json'), { ...base, state: 'running', startedAt });
  const log = createWriteStream(path.join(dir, 'output.log'));
  let written = 0;
  let truncated = false;
  /** @param {Buffer} chunk */
  const sink = (chunk) => {
    if (truncated) return;
    if (written + chunk.length > MAX_OUTPUT_BYTES) {
      log.write(chunk.subarray(0, MAX_OUTPUT_BYTES - written));
      log.write('\n[output truncated]\n');
      truncated = true;
      return;
    }
    written += chunk.length;
    log.write(chunk);
  };
  const tableDir = path.join(WORKSPACE, job.table);
  const st = await fs.lstat(tableDir).catch(() => null);
  let exitCode;
  if (!st?.isDirectory()) {
    sink(Buffer.from(`table folder ${job.table} is missing or not a real directory\n`));
    exitCode = 127;
  } else {
    /**
     * Run `cmd` in the table folder as dev, with its env files loaded (none for `name` null).
     * @param {string} cmd @param {string | null} name @param {Record<string, string>} [extra]
     */
    const asDev = (cmd, name, extra = {}) =>
      new Promise((resolve) => {
        // The folder is passed as $0 so names never need quoting.
        const child = spawn(
          'timeout',
          [
            '--kill-after=10s',
            '30m',
            'runuser',
            '-u',
            'dev',
            '--',
            'bash',
            '-lc',
            `cd "$0" && ${name ? `${envLoader(name)} && ` : ''}${cmd}`,
            tableDir,
          ],
          {
            env: {
              HOME: '/home/dev',
              USER: 'dev',
              PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
              LANG: 'C.UTF-8',
              // Services the script starts inherit this, so the Services tab knows their table (SPEC F8).
              JUNTO_TABLE: job.table,
              JUNTO_TABLE_DIR: tableDir,
              ...extra,
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
        child.stdout.on('data', sink);
        child.stderr.on('data', sink);
        child.on('error', (e) => {
          sink(Buffer.from(`${e.message}\n`));
          resolve(126);
        });
        child.on('close', (code) => resolve(code ?? 1));
      });
    await new Promise((resolve) => {
      // Not logged: housekeeping before every job.
      const c = spawn(
        'runuser',
        ['-u', 'dev', '--', 'sh', '-c', `cd "$0" && ${EXCLUDE_SECRETS}`, tableDir],
        {
          stdio: 'ignore',
        },
      );
      c.on('close', resolve);
      c.on('error', resolve);
    });
    if (job.reason === 'down') {
      exitCode = await bringDown(
        job.table,
        (s) => sink(Buffer.from(s)),
        (cmd) => /** @type {Promise<number>} */ (asDev(cmd, 'teardown')),
      );
    } else if (job.reason === 'deploy' && job.deploy) {
      exitCode = await asDev(DEPLOY, null, {
        JUNTO_DEPLOY_COMMIT: job.deploy.commit,
        JUNTO_DEPLOY_BRANCH: job.deploy.branch,
        JUNTO_DEPLOY_SCRIPT: job.deploy.script,
      });
    } else {
      exitCode = await asDev('exec bash .junto/setup.sh', 'setup').then(async (code) => {
        await recordSessions(job.table, startedAt).catch(() => {});
        return code;
      });
    }
  }
  await new Promise((r) => log.end(r));
  await writeJson(path.join(dir, 'status.json'), {
    ...base,
    state: exitCode === 0 ? 'succeeded' : 'failed',
    exitCode,
    startedAt,
    endedAt: Date.now(),
  });
  for (const f of ['', 'status.json', 'output.log']) await chownDev(path.join(dir, f));
}

/** Runs left "running" by a previous container are failed ("container restarted"). */
async function failStaleRuns() {
  for (const id of await fs.readdir(RUNS).catch(() => [])) {
    if (!ULID.test(id)) continue;
    const file = path.join(RUNS, id, 'status.json');
    const status = JSON.parse(await fs.readFile(file, 'utf8').catch(() => 'null'));
    if (status?.state === 'running') {
      await writeJson(file, {
        ...status,
        state: 'failed',
        exitCode: null,
        endedAt: Date.now(),
        error: 'container restarted',
      });
      await chownDev(file);
    } else if (status?.endedAt && Date.now() - status.endedAt > KEEP_RUNS_MS) {
      await fs.rm(path.join(RUNS, id), { recursive: true, force: true });
    }
  }
}

/** @param {Queue} queue */
async function readRequests(queue) {
  for (const name of await fs.readdir(REQUESTS).catch(() => [])) {
    if (!/^[0-9A-HJKMNP-TV-Z]{26}\.json$/.test(name)) continue;
    const file = path.join(REQUESTS, name);
    const st = await fs.lstat(file).catch(() => null);
    let job = null;
    if (st?.isFile() && st.size <= MAX_REQUEST_BYTES) {
      try {
        job = validateRequest(JSON.parse(await fs.readFile(file, 'utf8')));
      } catch {
        job = null;
      }
    }
    await fs.rm(file, { force: true });
    if (job) queue.push(job);
    else console.error(`setup-runner: ignored invalid request ${name}`);
  }
}

async function main() {
  for (const d of [SETUP, REQUESTS, RUNS]) {
    await fs.mkdir(d, { recursive: true });
    await chownDev(d);
  }
  await failStaleRuns();
  const queue = new Queue();
  // ADR 0008, 0038: a container start reruns the setup script of each table that has auto setup on.
  const auto = new Set(await autoSetupTables());
  for (const table of await tablesWithSetup())
    if (auto.has(table))
      queue.push({ id: ulid(), table, reason: 'container-start', requestedBy: null });
  for (;;) {
    await readRequests(queue).catch((e) => console.error('setup-runner: requests', e));
    const job = queue.shift();
    if (job) {
      console.log(`setup-runner: ${job.table} (${job.reason})`);
      await runJob(job).catch((e) => console.error('setup-runner: run', e));
    } else {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
