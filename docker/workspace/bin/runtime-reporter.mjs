// Every 5 s: write the listening TCP ports to /workspace/.junto-runtime/ports.json (SPEC F8).
// Every 10 s: write heartbeat.json with uptime, cgroup limits and Tailscale state (ADR 0019).
// The app treats both files as untrusted display data.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const OUT = '/workspace/.junto-runtime/ports.json';
const HEARTBEAT = '/workspace/.junto-runtime/heartbeat.json';
const LOGS = '/workspace/.junto-runtime/logs';
const LOG_LINES = 300;
const LOG_BYTES = 64 * 1024;

/** @param {string} p */
const readTrim = (p) =>
  fs.readFile(p, 'utf8').then(
    (s) => s.trim(),
    () => null,
  );

/** Write a file atomically, owned by dev. @param {string} file @param {unknown} value */
async function writeJson(file, value) {
  await fs.writeFile(`${file}.tmp`, JSON.stringify(value));
  await fs.chown(`${file}.tmp`, 1000, 1000);
  await fs.rename(`${file}.tmp`, file);
}

async function heartbeat() {
  let tailscale = { backendState: 'Unknown', dnsName: null };
  try {
    const { stdout } = await run('tailscale', ['status', '--json'], { timeout: 5000 });
    const s = JSON.parse(stdout);
    tailscale = {
      backendState: s.BackendState ?? 'Unknown',
      dnsName: s.Self?.DNSName?.replace(/\.$/, '') ?? null,
    };
  } catch {
    // keep Unknown
  }
  await writeJson(HEARTBEAT, {
    ts: Date.now(),
    uptimeSec: Math.round(process.uptime()),
    limits: {
      memoryMax: await readTrim('/sys/fs/cgroup/memory.max'),
      cpuMax: await readTrim('/sys/fs/cgroup/cpu.max'),
      pidsMax: await readTrim('/sys/fs/cgroup/pids.max'),
    },
    tailscale,
  });
}

/**
 * Parse `ss -ltnpH` output into one entry per port, sorted by port.
 * Columns: State Recv-Q Send-Q Local-Address:Port Peer-Address:Port Process
 * @param {string} text
 * @returns {{port: number, address: string, process: string | null, pid: number | null, cwd?: string | null, session?: string | null, hasLogs?: boolean, startedIn?: string | null}[]}
 */
export function parseSs(text) {
  /** @type {Map<number, {port: number, address: string, process: string | null, pid: number | null}>} */
  const byPort = new Map();
  for (const line of text.split('\n')) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5) continue;
    const local = cols[3] ?? '';
    const sep = local.lastIndexOf(':');
    if (sep < 0) continue;
    const port = Number(local.slice(sep + 1));
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    // Docker's embedded DNS resolver listens on 127.0.0.11 in every container: infrastructure, not a
    // dev server (SPEC F8 lists what people run).
    if (local.slice(0, sep) === '127.0.0.11') continue;
    const m = line.match(/users:\(\("([^"]{1,64})",pid=(\d+)/);
    if (m?.[1] === 'tailscaled') continue;
    if (!byPort.has(port)) {
      byPort.set(port, {
        port,
        address: local.slice(0, sep),
        process: m?.[1] ?? null,
        pid: m ? Number(m[2]) : null,
      });
    }
  }
  return [...byPort.values()].sort((a, b) => a.port - b.port);
}

/** Ports tailscaled listens on (root's view shows its process; the dev view can't). @param {string} text */
export function tailscaledPorts(text) {
  /** @type {Set<number>} */
  const out = new Set();
  for (const line of text.split('\n')) {
    if (!/users:\(\("tailscaled",/.test(line)) continue;
    const local = line.trim().split(/\s+/)[3] ?? '';
    const port = Number(local.slice(local.lastIndexOf(':') + 1));
    if (Number.isInteger(port)) out.add(port);
  }
  return out;
}

/**
 * Root sees every socket but, without CAP_SYS_PTRACE, not other users' processes; dev sees its own
 * processes (the dev servers). Merge by port, keeping whichever view knows the process.
 * @param {ReturnType<typeof parseSs>} root @param {ReturnType<typeof parseSs>} dev @param {Set<number>} skip
 */
export function mergePorts(root, dev, skip = new Set()) {
  /** @type {Map<number, ReturnType<typeof parseSs>[number]>} */
  const byPort = new Map();
  for (const p of [...root, ...dev]) {
    if (skip.has(p.port)) continue;
    const had = byPort.get(p.port);
    if (!had || (!had.process && p.process)) byPort.set(p.port, p);
  }
  return [...byPort.values()].sort((a, b) => a.port - b.port);
}

const SESSION = /^[\w.-]{1,64}$/;

/** tmux pane pid → session name, as dev (the AIs run dev servers in tmux, named "<owner>-<purpose>"). */
async function tmuxPanes() {
  /** @type {Map<number, string>} */
  const panes = new Map();
  try {
    const { stdout } = await run(
      'runuser',
      ['-u', 'dev', '--', 'tmux', 'list-panes', '-a', '-F', '#{pane_pid} #{session_name}'],
      { timeout: 3000 },
    );
    for (const line of stdout.split('\n')) {
      const [pid, name] = line.trim().split(' ');
      if (pid && name && SESSION.test(name)) panes.set(Number(pid), name);
    }
  } catch {
    // no tmux server: no sessions
  }
  return panes;
}

/** The tmux session a process runs in: walk up its parents to a pane's shell. @param {number} pid @param {Map<number, string>} panes */
async function sessionOf(pid, panes) {
  let p = pid;
  for (let i = 0; i < 30 && p > 1; i++) {
    const hit = panes.get(p);
    if (hit) return hit;
    const stat = await readTrim(`/proc/${p}/stat`);
    // "pid (comm) state ppid …": comm can contain spaces and parens, so split after the last ')'.
    const ppid = stat ? Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) : NaN;
    if (!Number.isInteger(ppid)) return null;
    p = ppid;
  }
  return null;
}

/** @param {string} cmd @param {string[]} args */
const asDev = (cmd, args) => run('runuser', ['-u', 'dev', '--', cmd, ...args], { timeout: 5000 });

/**
 * What `tailscale serve` exposes from this node: web paths (proxy, files, text) and raw TCP forwards, and
 * whether Funnel makes them public. `targetPort` is the local port a proxy or forward points at, so the
 * app can show the served URL on that port's row.
 * @param {unknown} status `tailscale serve status --json`
 * @returns {{url: string, target: string, targetPort: number | null, kind: 'https' | 'tcp', funnel: boolean}[]}
 */
export function parseServe(status) {
  /** @type {{url: string, target: string, targetPort: number | null, kind: 'https' | 'tcp', funnel: boolean}[]} */
  const out = [];
  if (!status || typeof status !== 'object') return out;
  const st = /** @type {Record<string, any>} */ (status);
  const funnel = new Set(Object.keys(st.AllowFunnel ?? {}).filter((k) => st.AllowFunnel[k]));
  /** @param {string} target */
  const portOf = (target) => {
    const m = /^(?:https?:\/\/|tcp:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})(?:\/|$)/.exec(
      target,
    );
    return m ? Number(m[1]) : null;
  };
  for (const [hostPort, web] of Object.entries(st.Web ?? {})) {
    const [host, port] = hostPort.split(/:(?=\d+$)/);
    if (!host || !/^[a-z0-9.-]+$/i.test(host)) continue;
    const base = `https://${host}${port && port !== '443' ? `:${port}` : ''}`;
    for (const [path, h] of Object.entries(/** @type {any} */ (web)?.Handlers ?? {})) {
      const target =
        typeof h?.Proxy === 'string'
          ? h.Proxy
          : typeof h?.Path === 'string'
            ? `file ${h.Path}`
            : 'text';
      out.push({
        url: `${base}${path.startsWith('/') ? path : `/${path}`}`.slice(0, 300),
        target: target.slice(0, 300),
        targetPort: typeof h?.Proxy === 'string' ? portOf(h.Proxy) : null,
        kind: 'https',
        funnel: funnel.has(hostPort),
      });
    }
  }
  for (const [port, t] of Object.entries(st.TCP ?? {})) {
    const fwd = /** @type {any} */ (t)?.TCPForward;
    if (typeof fwd !== 'string') continue; // HTTPS listeners are covered by Web above
    out.push({
      url: `tcp :${port}`,
      target: fwd.slice(0, 300),
      targetPort: portOf(fwd),
      kind: 'tcp',
      funnel: false,
    });
  }
  return out.slice(0, 50);
}

async function collectServe() {
  try {
    const { stdout } = await run('tailscale', ['serve', 'status', '--json'], { timeout: 5000 });
    return parseServe(JSON.parse(stdout || '{}'));
  } catch {
    return [];
  }
}

/**
 * Where a process was started from: daemons (postgres, redis) move to their data folder, but keep the
 * environment they were started with. JUNTO_TABLE (set by the setup runner) wins, else PWD.
 * @param {string} environ the NUL-separated /proc/<pid>/environ
 */
export function startedInFrom(environ) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const kv of environ.split('\0')) {
    const i = kv.indexOf('=');
    if (i > 0) env[kv.slice(0, i)] = kv.slice(i + 1);
  }
  const table = env.JUNTO_TABLE;
  if (table && /^[a-z0-9][a-z0-9-]{0,39}$/.test(table)) return `/workspace/${table}`;
  const pwd = env.PWD;
  return pwd && pwd.startsWith('/') && pwd.length <= 512 ? pwd : null;
}

/** The listening ports with process, folder and tmux session, merged from root's and dev's views. */
export async function collectPorts() {
  const rootSs = (await run('ss', ['-ltnpH'])).stdout;
  const devSs = await asDev('ss', ['-ltnpH']).then(
    (r) => r.stdout,
    () => '',
  );
  const ports = mergePorts(parseSs(rootSs), parseSs(devSs), tailscaledPorts(rootSs));
  const panes = await tmuxPanes();
  for (const p of ports) {
    if (!p.pid) continue;
    // Which table a process belongs to; read as dev, who owns the dev servers.
    p.cwd = await asDev('readlink', [`/proc/${p.pid}/cwd`]).then(
      (r) => r.stdout.trim() || null,
      () => null,
    );
    p.session = await sessionOf(p.pid, panes);
    p.startedIn = await asDev('cat', [`/proc/${p.pid}/environ`]).then(
      (r) => startedInFrom(r.stdout),
      () => null,
    );
  }
  return ports;
}

/**
 * Recent output of a service, for the Services tab: its tmux pane (how the AIs run dev servers), or the
 * file its stdout goes to (e.g. a log file a setup script redirected to). Read as dev. Null if neither.
 * @param {{pid: number | null, session?: string | null}} p
 */
async function recentOutput(p) {
  // The process's own output file first (servers started in the background often redirect to one),
  // then its tmux pane. A capture that's only blank lines counts as nothing.
  if (p.pid) {
    for (const fd of [1, 2]) {
      const out = await asDev('readlink', [`/proc/${p.pid}/fd/${fd}`]).then(
        (r) => r.stdout.trim(),
        () => '',
      );
      if (!out.startsWith('/') || out.startsWith('/dev/') || out.startsWith('/proc/')) continue;
      const r = await asDev('tail', ['-c', String(LOG_BYTES), '--', out]).catch(() => null);
      if (r?.stdout.trim()) return r.stdout;
    }
  }
  if (p.session) {
    const r = await asDev('tmux', [
      'capture-pane',
      '-p',
      '-J',
      '-t',
      `=${p.session}:`,
      '-S',
      `-${LOG_LINES}`,
    ]).catch(() => null);
    const text = r?.stdout.replace(/\s+$/, '') ?? '';
    if (text.trim()) return text.slice(-LOG_BYTES);
  }
  return null;
}

/**
 * Write each service's recent output to logs/<port>.log and drop files for ports that are gone.
 * @param {ReturnType<typeof parseSs>} ports
 */
export async function writeLogs(ports) {
  await fs.mkdir(LOGS, { recursive: true });
  await fs.chown(LOGS, 1000, 1000).catch(() => {});
  /** @type {Set<string>} */
  const keep = new Set();
  for (const p of ports) {
    const text = await recentOutput(p);
    p.hasLogs = text !== null;
    if (text === null) continue;
    const file = `${LOGS}/${p.port}.log`;
    keep.add(`${p.port}.log`);
    await fs.writeFile(`${file}.tmp`, text);
    await fs.chown(`${file}.tmp`, 1000, 1000);
    await fs.rename(`${file}.tmp`, file);
  }
  for (const f of await fs.readdir(LOGS).catch(() => [])) {
    if (/^\d+\.log$/.test(f) && !keep.has(f)) await fs.rm(`${LOGS}/${f}`, { force: true });
  }
}

async function tick() {
  const [ports, served] = await Promise.all([collectPorts(), collectServe()]);
  await writeLogs(ports).catch((e) => console.error('logs', e));
  await writeJson(OUT, { ts: Date.now(), ports, served }); // atomic: readers never see half a file
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (let i = 0; ; i++) {
    await tick().catch((e) => console.error('ports', e));
    if (i % 2 === 0) await heartbeat().catch((e) => console.error('heartbeat', e));
    await new Promise((r) => setTimeout(r, 5000));
  }
}
