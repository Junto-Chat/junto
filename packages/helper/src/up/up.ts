import { say, spin } from '../os/spinner';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import {
  helperBinaryName,
  helperTarget,
  helperUpdateAvailable,
  parseChecksums,
} from '@junto/shared';
import { juntoHome, loadConfig } from '../config';
import { ask, copyToClipboard, execLive, openUrl, type Exec } from '../os/exec';
import { checkClaude } from '../claude/version';
import { checkSsh } from '../ssh/check';
import { VERSION } from '../version';
import { selfBuild } from '../os/self-build';
import {
  checkDocker,
  checkTailscale,
  defaultHostname,
  findLoginUrl,
  parseTailscaleStatus,
  validHostname,
  type Check,
} from './checks';
import { renderRoomEnv } from '@junto/shared';
import { hostCompose } from './compose';
import { POLICY_INSTRUCTIONS, tailnetPolicy } from './policy';
import { helperServiceStatus } from './service-control';

const REPO = 'https://github.com/Junto-Chat/junto';
const icon = { pass: '✓', warn: '!', fail: '✗' } as const;
const show = (c: Check) => {
  say(`${icon[c.status]} ${c.name}: ${c.detail}`);
  if (c.fix && c.status !== 'pass') say(`    → ${c.fix}`);
};

type HostState = {
  policyDone?: boolean;
  hostname?: string;
  appDns?: string;
  wsDns?: string;
  version?: string;
  source?: string;
};
const hostFile = () => path.join(juntoHome(), 'host.json');
async function loadHost(): Promise<HostState> {
  return JSON.parse((await readFile(hostFile(), 'utf8').catch(() => '{}')) || '{}') as HostState;
}
async function saveHost(h: HostState): Promise<void> {
  await mkdir(juntoHome(), { recursive: true, mode: 0o700 });
  await writeFile(hostFile(), JSON.stringify(h, null, 2) + '\n', { mode: 0o600 });
}

/**
 * The one writer of ~/.junto/.env (ADR 0021): rewrites the keys `junto up` owns, keeps the operator's own
 * keys (JUNTO_WS_MEM, JUNTO_WATCH_POLL, …) and comments, always mode 0600.
 */
async function writeRoomEnvFile(values: { hostname: string; hostLogin: string }): Promise<void> {
  const file = path.join(juntoHome(), '.env');
  const existing = await readFile(file, 'utf8').catch(() => '');
  await writeFile(file, renderRoomEnv(values, existing), { mode: 0o600 });
  await chmod(file, 0o600); // writeFile's mode only applies when it creates the file
}

const composeArgs = () => [
  'compose',
  '-p',
  'junto',
  '-f',
  path.join(juntoHome(), 'compose.yaml'),
  '--env-file',
  path.join(juntoHome(), '.env'),
];

async function containersExist(exec: Exec): Promise<boolean> {
  const r = await exec('docker', [
    'ps',
    '-a',
    '--filter',
    'name=^/junto-(app|workspace)$',
    '--format',
    '{{.Names}}',
  ]);
  return r.stdout.trim().length > 0;
}

/** Build both images for this version, from the matching git tag or a local checkout (ADR 0017). */
async function buildImages(version: string, source?: string): Promise<boolean> {
  const ctx = source ? path.resolve(source) : `${REPO}.git#v${version}`;
  for (const [img, file] of [
    ['app', 'docker/app/Dockerfile'],
    ['workspace', 'docker/workspace/Dockerfile'],
  ] as const) {
    say(
      `Building junto/${img}:${version} from ${source ? ctx : `the v${version} tag`} (the first build takes a few minutes)…`,
    );
    const code = await execLive('docker', [
      'build',
      '-t',
      `junto/${img}:${version}`,
      '-f',
      source ? path.join(ctx, file) : file,
      ctx,
    ]);
    if (code !== 0) {
      say(
        `✗ Building junto/${img} failed.${source ? '' : ' If the repo is private, use: junto up --source <path to a checkout>'}`,
      );
      return false;
    }
  }
  return true;
}

/** Wait for one container's Tailscale node: open its sign-in link if needed, return its real DNS name. */
async function signIn(
  exec: Exec,
  container: 'junto-app' | 'junto-workspace',
  label: string,
): Promise<string | null> {
  const statusArgs =
    container === 'junto-app'
      ? ['exec', container, 'tailscale', '--socket=/tmp/tailscaled.sock', 'status', '--json']
      : ['exec', container, 'tailscale', 'status', '--json'];
  return spin(`Waiting for ${label} to come online`, async (spinner) => {
    let opened = false;
    const deadline = Date.now() + 15 * 60_000;
    while (Date.now() < deadline) {
      const st = await exec('docker', statusArgs, { timeoutMs: 15_000 });
      if (st.stdout.trim().startsWith('{')) {
        const s = parseTailscaleStatus(st.stdout);
        if (s.backendState === 'Running' && s.dnsName) {
          say(`✓ ${label} is online as ${s.dnsName}`);
          return s.dnsName;
        }
      }
      if (!opened) {
        const logs = await exec('docker', ['logs', container], { timeoutMs: 15_000 });
        const url = findLoginUrl(logs.stdout + logs.stderr);
        if (url) {
          say(`\n${label}: sign in to Tailscale (opening your browser):\n    ${url}\n`);
          await openUrl(exec, url);
          opened = true;
          spinner.set(`Waiting for you to sign in (${label})`);
        }
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    say(`✗ ${label} didn't come online in 15 minutes. Check: docker logs ${container}`);
    return null;
  });
}

/** `junto up` (SPEC F10.1). */
export async function up(
  exec: Exec,
  o: { source?: string; join?: (url: string) => Promise<number> },
): Promise<number> {
  const docker = await checkDocker(exec);
  show(docker);
  if (docker.status === 'fail') return 1;
  const ts = await checkTailscale(exec);
  show(ts);
  if (ts.status === 'fail' || !ts.info) return 1;
  const host = await loadHost();
  const version = VERSION;

  if (await containersExist(exec)) {
    const choice = (
      await ask(
        'The room server already exists. [s]tart, [r]estart, [u]pdate, s[t]atus or [q]uit?',
        's',
      )
    ).toLowerCase();
    if (choice.startsWith('q')) return 0;
    if (choice === 't' || choice.startsWith('stat')) return status(exec);
    if (choice.startsWith('r'))
      return (await execLive('docker', [...composeArgs(), 'restart'])) === 0 ? 0 : 1;
    if (choice.startsWith('u')) {
      if (!(await buildImages(version, o.source ?? host.source))) return 1;
      await writeFile(path.join(juntoHome(), 'compose.yaml'), hostCompose(version));
      await writeRoomEnvFile({
        hostname: host.hostname ?? defaultHostname(userInfo().username),
        hostLogin: ts.info.login,
      });
      // Recreate the containers; NEVER `down -v`: the three volumes hold everything.
      const code = await execLive('docker', [...composeArgs(), 'up', '-d', '--force-recreate']);
      if (code === 0) await saveHost({ ...host, version });
      say(
        code === 0
          ? '✓ Updated. The workspace reruns every setup script as it starts.'
          : '✗ Update failed.',
      );
      return code === 0 ? 0 : 1;
    }
    return (await execLive('docker', [...composeArgs(), 'up', '-d'])) === 0 ? 0 : 1;
  }

  if (!host.policyDone) {
    const policy = tailnetPolicy(ts.info.login);
    say(POLICY_INSTRUCTIONS);
    say(policy);
    say(
      (await copyToClipboard(exec, policy)) ? '(copied to your clipboard)' : '(copy it from above)',
    );
    await openUrl(exec, 'https://login.tailscale.com/admin/acls/file');
    say(
      'Also turn on MagicDNS and HTTPS Certificates on the DNS page: https://login.tailscale.com/admin/dns',
    );
    await ask('Press Enter when the policy is saved and HTTPS certificates are on…');
    host.policyDone = true;
    await saveHost(host);
  }

  let hostname = await ask(
    'Name for the room server',
    host.hostname ?? defaultHostname(userInfo().username),
  );
  while (!validHostname(hostname))
    hostname = await ask(
      'Use lowercase letters, digits and dashes:',
      defaultHostname(userInfo().username),
    );
  if (!(await buildImages(version, o.source))) return 1;

  await mkdir(juntoHome(), { recursive: true, mode: 0o700 });
  await writeFile(path.join(juntoHome(), 'compose.yaml'), hostCompose(version));
  await writeRoomEnvFile({ hostname, hostLogin: ts.info.login });
  if ((await execLive('docker', [...composeArgs(), 'up', '-d'])) !== 0) return 1;

  say(
    '\nTwo Tailscale sign-ins, one per container. Sign in as yourself (you must be a tailnet admin).',
  );
  const appDns = await signIn(exec, 'junto-app', '1 of 2: room app');
  const wsDns = appDns ? await signIn(exec, 'junto-workspace', '2 of 2: workspace') : null;
  if (!appDns || !wsDns) return 1;
  for (const [want, got] of [
    [hostname, appDns],
    [`${hostname}-ws`, wsDns],
  ] as const) {
    if (!got.startsWith(`${want}.`))
      say(
        `! Tailscale named the node ${got} (an old machine called ${want} probably exists). Delete it in the admin console to get the name back.`,
      );
  }
  await saveHost({
    ...host,
    hostname,
    appDns,
    wsDns,
    version,
    ...(o.source ? { source: path.resolve(o.source) } : {}),
  });
  const url = `https://${appDns}`;
  say(`\n✓ Your room server is up: ${url}`);
  await openUrl(exec, url);
  if (
    o.join &&
    (await ask('Set up your own helper on this laptop too (junto join)? [Y/n]', 'y'))
      .toLowerCase()
      .startsWith('y')
  ) {
    return o.join(url);
  }
  return 0;
}

export async function down(): Promise<number> {
  // Stop, don't remove: installed packages in the containers and all volumes survive.
  return (await execLive('docker', [...composeArgs(), 'stop'])) === 0 ? 0 : 1;
}

export async function status(exec: Exec): Promise<number> {
  const ps = await exec('docker', [
    'ps',
    '-a',
    '--filter',
    'name=^/junto-',
    '--format',
    '{{.Names}}\t{{.Status}}',
  ]);
  say(
    ps.stdout.trim()
      ? `Containers:\n${ps.stdout.trim().replace(/^/gm, '  ')}`
      : 'No room server containers on this machine.',
  );
  const nodes = await spin('Asking the containers for their tailnet status', async () => {
    const lines: string[] = [];
    for (const [c, args] of [
      [
        'junto-app',
        ['exec', 'junto-app', 'tailscale', '--socket=/tmp/tailscaled.sock', 'status', '--json'],
      ],
      ['junto-workspace', ['exec', 'junto-workspace', 'tailscale', 'status', '--json']],
    ] as const) {
      const r = await exec('docker', [...args], { timeoutMs: 15_000 });
      if (r.stdout.trim().startsWith('{')) {
        const s = parseTailscaleStatus(r.stdout);
        lines.push(`  ${c}: tailnet ${s.backendState}${s.dnsName ? ` as ${s.dnsName}` : ''}`);
      }
    }
    return lines;
  });
  for (const l of nodes) say(l);
  say(`Helper service: ${await helperServiceStatus(exec)}`);
  const cfg = await loadConfig();
  if (cfg) {
    const info = await fetch(`${cfg.serverUrl}/api/server-info`)
      .then((r) => (r.ok ? (r.json() as Promise<{ version: string }>) : null))
      .catch(() => null);
    say(`Versions: this CLI ${VERSION}, server ${info?.version ?? 'unreachable'}`);
  }
  return 0;
}

/** `junto doctor`: every check from up and join, each with PASS/WARN/FAIL and a fix. */
export async function doctor(exec: Exec): Promise<number> {
  const checks = await spin('Running checks', () => doctorChecks(exec));
  for (const c of checks) show(c);
  return checks.some((c) => c.status === 'fail') ? 1 : 0;
}

async function doctorChecks(exec: Exec): Promise<Check[]> {
  const checks: Check[] = [];
  const cfg = await loadConfig();
  const host = await loadHost();
  if (host.hostname) {
    const d = await checkDocker(exec);
    checks.push(d);
    if (d.status !== 'fail') {
      const mem = await exec('docker', [
        'inspect',
        'junto-workspace',
        '--format',
        '{{.HostConfig.Memory}}',
      ]);
      checks.push(
        mem.stdout.trim() === '0'
          ? {
              status: 'warn',
              name: 'Resource limits',
              detail: 'the workspace has no memory limit',
              fix: 'Rootless Docker needs cgroup delegation (docs/setup.md → Linux host, step 2).',
            }
          : {
              status: 'pass',
              name: 'Resource limits',
              detail: `workspace memory limit ${Math.round(Number(mem.stdout.trim()) / 2 ** 30)} GB`,
            },
      );
    }
    const df = await exec('df', ['-Pk', homedir()]);
    const freeKb = Number(df.stdout.trim().split('\n')[1]?.split(/\s+/)[3] ?? 0);
    checks.push(
      freeKb < 5 * 2 ** 20
        ? {
            status: 'warn',
            name: 'Disk',
            detail: `only ${Math.round(freeKb / 2 ** 20)} GB free`,
            fix: 'Free up space: images, databases and caches grow.',
          }
        : { status: 'pass', name: 'Disk', detail: `${Math.round(freeKb / 2 ** 20)} GB free` },
    );
  }
  checks.push(await checkTailscale(exec));
  if (!cfg) {
    checks.push({
      status: 'fail',
      name: 'Helper config',
      detail: 'not set up',
      fix: 'junto join <room server url>',
    });
  } else {
    const me = await fetch(`${cfg.serverUrl}/api/me`)
      .then((r) => r.status)
      .catch(() => 0);
    checks.push(
      me === 200
        ? { status: 'pass', name: 'Room server', detail: `${cfg.serverUrl} knows who you are` }
        : me === 401
          ? {
              status: 'fail',
              name: 'Room server',
              detail: "reachable, but it didn't get your tailnet identity",
              fix: 'Open it from your own (untagged) device; see docs/setup.md → Troubleshooting.',
            }
          : {
              status: 'fail',
              name: 'Room server',
              detail: `${cfg.serverUrl} is unreachable`,
              fix: 'Is Tailscale on, and is the host running `junto up`?',
            },
    );
    const info = await fetch(`${cfg.serverUrl}/api/server-info`)
      .then((r) => (r.ok ? (r.json() as Promise<{ version: string }>) : null))
      .catch(() => null);
    if (info) {
      // Compare the binary itself: a rebuilt room server has new code under the same version.
      const sums = await fetch(`${cfg.serverUrl}/download/checksums.txt`)
        .then((r) => (r.ok ? r.text() : null))
        .catch(() => null);
      const stale = helperUpdateAvailable({
        build: await selfBuild(),
        version: VERSION,
        serverVersion: info.version,
        checksums: sums === null ? null : parseChecksums(sums),
      });
      checks.push(
        stale
          ? {
              status: 'warn',
              name: 'Versions',
              detail: `the room server has a newer junto (CLI ${VERSION}, server ${info.version})`,
              fix: 'junto update',
            }
          : { status: 'pass', name: 'Versions', detail: `CLI matches the server (${VERSION})` },
      );
    }
    const ssh = await checkSsh(cfg.sshAlias);
    const sshErr = ssh
      ? ''
      : (
          await exec('ssh', [
            '-o',
            'BatchMode=yes',
            '-o',
            'ConnectTimeout=10',
            cfg.sshAlias,
            'true',
          ])
        ).stderr;
    checks.push(
      ssh
        ? { status: 'pass', name: 'SSH', detail: `ssh ${cfg.sshAlias} works` }
        : {
            status: 'fail',
            name: 'SSH',
            detail: `ssh ${cfg.sshAlias} fails`,
            fix: /IDENTIFICATION HAS CHANGED/.test(sshErr)
              ? `The workspace's identity was reset: ssh-keygen -R ${cfg.workspaceHost}`
              : "Check the tailnet policy's ssh rule and that the workspace container is online.",
          },
    );
    const c = await checkClaude(cfg.claudePath);
    checks.push(
      c.ok
        ? { status: 'pass', name: 'Claude Code', detail: `${c.version}, signed in` }
        : {
            status: 'fail',
            name: 'Claude Code',
            detail: c.problem ?? 'not ready',
            fix: 'Install or update Claude Code, run `claude` once to sign in, then `junto join` again.',
          },
    );
    const svc = await helperServiceStatus(exec);
    checks.push(
      svc === 'running'
        ? { status: 'pass', name: 'Helper service', detail: 'running' }
        : {
            status: 'warn',
            name: 'Helper service',
            detail: svc,
            fix: 'junto helper start   (or rerun junto join)',
          },
    );
  }
  return checks;
}

/** `junto update`: replace this binary with the server's (or GitHub's), verified, then restart the helper. */
export async function selfUpdate(exec: Exec): Promise<number> {
  const cfg = await loadConfig();
  const target = helperTarget(process.platform, process.arch);
  if (!target) {
    say(`✗ No junto binary for ${process.platform}-${process.arch}.`);
    return 1;
  }
  const name = helperBinaryName(target);
  const base = cfg ? `${cfg.serverUrl}/download` : `${REPO}/releases/latest/download`;
  const got = await spin(`Downloading ${name}`, async () => {
    const [bin, sums] = await Promise.all([
      fetch(`${base}/${name}`),
      fetch(`${base}/checksums.txt`),
    ]);
    if (!bin.ok || !sums.ok) return null;
    return { data: Buffer.from(await bin.arrayBuffer()), sums: await sums.text() };
  }).catch(() => null);
  if (!got) {
    say(`✗ Couldn't download ${name} from ${base}`);
    return 1;
  }
  const data = got.data;
  const want = parseChecksums(got.sums).get(name);
  const sha = createHash('sha256').update(data).digest('hex');
  if (!want || want !== sha) {
    say('✗ Checksum mismatch: nothing was changed.');
    return 1;
  }
  if ((await selfBuild())?.sha256 === sha) {
    say(`✓ Already up to date with ${base}.`);
    return 0;
  }
  const dest = path.join(homedir(), '.local', 'bin', 'junto');
  const tmp = path.join(path.dirname(dest), '.junto-new');
  await mkdir(path.dirname(dest), { recursive: true });
  await writeFile(tmp, data);
  await chmod(tmp, 0o755);
  await rename(tmp, dest); // safe while running: the old inode stays until we exit
  say(`✓ Updated ${dest}`);
  const restart = await spin('Restarting the helper service', () =>
    process.platform === 'darwin'
      ? exec('launchctl', ['kickstart', '-k', `gui/${process.getuid?.() ?? 501}/dev.junto.helper`])
      : exec('systemctl', ['--user', 'restart', 'junto-helper']),
  );
  say(
    restart.code === 0
      ? '✓ Restarted the helper service.'
      : '! Restart the helper yourself if it is running: junto helper start',
  );
  return 0;
}
