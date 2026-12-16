import path from 'node:path';
import { allowOutput, checkToolUse, geminiAllowOutput } from './claude/guard';
import { realExec, openUrl } from './os/exec';
import { say, spin } from './os/spinner';
import { selfBuild } from './os/self-build';
import { checkTailscale } from './up/checks';
import { installHelperService } from './up/service-control';
import { parseShellProbe, servicePath, shellProbeScript } from './service/service';
import { helperLog } from './log';
import { selfCommand } from './claude/args';
import { checkClaude } from './claude/version';
import { juntoHome, loadConfig, saveConfig, type HelperConfig } from './config';
import { serverApi } from './api';
import { RunManager } from './runs/run-manager';
import { checkSsh, writeSshConfig } from './ssh/check';
import { VERSION } from './version';
import { HelperSocket } from './ws-client';
import { PROVIDERS } from './providers';
import { keySet, keysFile } from './keys';
import { watchFile, unwatchFile } from 'node:fs';
import type { ProviderStatus } from '@junto/shared';

/** Tables your AI works at at once unless ~/.junto/config.json says otherwise (ADR 0032). */
const DEFAULT_MAX_PARALLEL = 3;
let fileLog: ((line: string) => void) | undefined;
const sayAndLog = (s: string) => {
  say(s);
  fileLog?.(s);
};

/** `junto hook pretooluse --alias <alias>`: Claude Code runs this before every tool call. */
export async function hookPreToolUse(
  alias: string,
  format: 'claude' | 'gemini' | 'hermes' = 'claude',
): Promise<number> {
  let input = '';
  for await (const chunk of process.stdin) input += String(chunk);
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    parsed = null;
  }
  if (format === 'hermes') {
    process.stdout.write(`${hermesHookOutput(parsed, alias)}\n`);
    return 0;
  }
  const r = checkToolUse(parsed, alias);
  if (r.ok) {
    process.stdout.write(`${format === 'gemini' ? geminiAllowOutput() : allowOutput()}\n`);
    return 0;
  }
  // Exit code 2 blocks the call; Claude sees stderr as the reason (verified on 2.1.330).
  process.stderr.write(`${r.reason}\n`);
  return 2;
}

/**
 * Hermes Agent's `pre_tool_call` shell hook (ADR 0050): its `terminal` tool goes through the same guard as
 * every other agent's shell; its own image and video tools are allowed (they make files in Hermes's home,
 * collected after the turn like Codex's images); anything else is blocked. Hermes reads the decision as
 * JSON on stdout.
 */
export function hermesHookOutput(input: unknown, alias: string): string {
  const o = (input ?? {}) as { tool_name?: unknown; tool_input?: { command?: unknown } };
  if (o.tool_name === 'image_generate' || o.tool_name === 'video_generate') return '{}';
  const r =
    o.tool_name === 'terminal'
      ? checkToolUse({ tool_name: 'run_shell_command', tool_input: o.tool_input }, alias)
      : checkToolUse(input, alias);
  return r.ok ? '{}' : JSON.stringify({ decision: 'block', reason: r.reason });
}

/**
 * `junto git fetch|pull|push [<branch>]`, `junto git pr|pr-edit` (ADR 0055) and `junto deploy` (ADR 0028). The AI runs these on this laptop;
 * the app does the work with this user's GitHub token, tied to their AI's running turn.
 */
export async function broker(
  req:
    | { op: 'fetch' | 'pull' | 'push'; branch?: string }
    | { op: 'pr'; branch: string; title: string; body: string }
    | { op: 'pr-edit'; number: number; title?: string; body?: string }
    | 'deploy',
): Promise<number> {
  const config = await loadConfig();
  if (!config) {
    process.stderr.write('Not joined to a room yet: run `junto join <server-url>` first.\n');
    return 1;
  }
  const api = serverApi(config.serverUrl, config.devAs);
  try {
    // Set by the helper for the Claude process this command runs in (ADR 0032).
    const runId = /^[0-9A-HJKMNP-TV-Z]{26}$/.test(process.env.JUNTO_RUN_ID ?? '')
      ? process.env.JUNTO_RUN_ID
      : undefined;
    const r =
      req === 'deploy'
        ? await api.aiDeploy(runId)
        : req.op === 'pr'
          ? await api.aiPullRequest({
              branch: req.branch,
              title: req.title,
              body: req.body,
              ...(runId ? { runId } : {}),
            })
          : req.op === 'pr-edit'
            ? await api.aiPullRequestEdit({
                number: req.number,
                ...(req.title !== undefined ? { title: req.title } : {}),
                ...(req.body !== undefined ? { body: req.body } : {}),
                ...(runId ? { runId } : {}),
              })
            : await api.aiGit({ ...req, ...(runId ? { runId } : {}) });
    say(r.message);
    return 0;
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}

/** `junto join <server-url>` (F10.2). */
export async function join(
  serverUrl: string,
  o: { claude?: string; devAs?: string; skipSsh?: boolean; noService?: boolean },
): Promise<number> {
  const exec = realExec();
  const api = serverApi(serverUrl, o.devAs);
  const ts = await checkTailscale(exec);
  if (ts.status === 'fail') say(`! ${ts.detail}. ${ts.fix ?? ''}`);
  let info;
  try {
    info = await spin(`Connecting to ${api.base}`, () => api.serverInfo());
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/HTTP 401/.test(msg))
      say(
        "✗ Tailscale is connected, but the server didn't get your identity (a tagged or shared device?). See docs/setup.md → Troubleshooting.",
      );
    else
      say(
        "✗ This computer can't reach the room server. If you were invited: accept the tailnet invite link from your host, make sure Tailscale is on, and ask your host to add your tailnet login to group:junto in the tailnet policy. Then rerun.",
      );
    return 1;
  }
  say(`✓ Room server ${info.appUrl} (workspace: ${info.workspaceHost})`);

  // Find claude (and node) the way the user's own shell does, so nvm/mise/asdf installs work.
  let found = { claude: null as string | null, node: null as string | null };
  if (!o.claude) {
    const shell = process.env.SHELL ?? '/bin/sh';
    const probe = await spin('Looking for Claude Code', () =>
      exec(shell, ['-ic', shellProbeScript()], { timeoutMs: 20_000 }),
    );
    found = parseShellProbe(probe.stdout);
  }
  const claudePath = o.claude ?? found.claude ?? 'claude';
  const c = await spin('Checking Claude Code', () => checkClaude(claudePath));
  say(c.ok ? `✓ Claude Code ${c.version}, signed in (${claudePath})` : `✗ ${c.problem}`);
  if (!c.ok && !c.version) return 1;

  if (!o.skipSsh) {
    const file = await writeSshConfig(info.sshAlias, info.workspaceHost);
    say(`✓ SSH alias "${info.sshAlias}" written to ${file}`);
    say(
      (await spin(`Testing ssh ${info.sshAlias}`, () => checkSsh(info.sshAlias)))
        ? `✓ ssh ${info.sshAlias} works`
        : `✗ ssh ${info.sshAlias} failed (is the workspace online, and does the tailnet policy have the ssh rule?)`,
    );
  }
  const config: HelperConfig = {
    serverUrl: api.base,
    sshAlias: info.sshAlias,
    workspaceHost: info.workspaceHost,
    claudePath,
    ...(o.devAs ? { devAs: o.devAs } : {}),
  };
  await saveConfig(config);
  say(`✓ Saved ${path.join(juntoHome(), 'config.json')}`);

  const compiled = selfCommand().length === 1;
  if (o.noService || !compiled) {
    say(
      compiled
        ? 'Start your helper with: junto helper run'
        : 'Running from source: start the helper with `… helper run` (no service installed).',
    );
  } else {
    const svc = await spin('Installing the helper service', () =>
      installHelperService(exec, {
        binary: process.execPath,
        path: servicePath({
          claude: claudePath.startsWith('/') ? claudePath : found.claude,
          node: found.node,
        }),
      }),
    );
    say(
      svc.ok
        ? `✓ Helper installed as a background service (${svc.detail})`
        : `✗ Couldn't install the helper service: ${svc.detail}. Run it by hand: junto helper run`,
    );
  }
  await openUrl(exec, info.appUrl);
  return 0;
}

/** `junto helper run`: connect, report status, and run Claude Code when tagged. */
export async function helperRun(): Promise<number> {
  const config = await loadConfig();
  if (!config) {
    say('Not set up yet: run `junto join <server-url>` first.');
    return 1;
  }
  fileLog = helperLog();
  const api = serverApi(config.serverUrl, config.devAs);
  let claude = await checkClaude(config.claudePath);
  let sshOk = await checkSsh(config.sshAlias);
  // Which binary this is, so the server can say "run junto update" after it's rebuilt.
  const build = await selfBuild();
  say(
    `${claude.ok ? '✓' : '✗'} Claude Code ${claude.version ?? '(missing)'}${claude.problem ? `: ${claude.problem}` : ''}`,
  );
  say(`${sshOk ? '✓' : '✗'} ssh ${config.sshAlias}`);
  // ADR 0045: the coding agents this helper can run, for the server (Settings shows what's missing).
  const checkProviders = async (): Promise<ProviderStatus[]> =>
    Promise.all(
      Object.values(PROVIDERS).map(async (p) => {
        const c =
          p.id === 'claude'
            ? claude
            : await p.check(config.commands?.[p.commandId ?? p.id] ?? p.defaultCommand);
        const hasKey = keySet(p.id);
        return {
          id: p.id,
          ok: c.ok,
          version: c.version,
          ...(c.problem ? { problem: c.problem.slice(0, 500) } : {}),
          ...(hasKey !== undefined ? { keySet: hasKey } : {}),
          ...('models' in c && c.models ? { models: c.models } : {}),
        };
      }),
    );
  let providerStatus = await checkProviders();

  const runs = new RunManager({
    claudePath: config.claudePath,
    scratchRoot: path.join(juntoHome(), 'scratch'),
    hookCommand: selfCommand(),
    model: config.model,
    ...(config.commands ? { commands: config.commands } : {}),
    maxParallel: config.maxParallel ?? DEFAULT_MAX_PARALLEL,
    fetchContext: (runId) => api.runContext(runId),
    send: (e) => socket.send(e),
    log: (m) => sayAndLog(m),
    upload: (tableId, name, bytes) => api.upload(tableId, name, bytes),
  });
  const socket = new HelperSocket(api.wsUrl, {
    headers: api.headers,
    hello: () => ({
      version: VERSION,
      sshAlias: config.sshAlias,
      claudeOk: claude.ok,
      claudeVersion: claude.version,
      sshOk,
      build,
      maxParallel: config.maxParallel ?? DEFAULT_MAX_PARALLEL,
      activeRunIds: runs.activeRunIds,
      providers: providerStatus,
    }),
    onEvent: (e) => {
      if (e.type === 'ai.run.requested') sayAndLog(`▶ run ${e.payload.runId}`);
      runs.handle(e);
    },
    onStatus: (s, detail) =>
      say(
        s === 'open'
          ? `✓ connected to ${api.base}`
          : `… disconnected (${detail ?? ''}), reconnecting`,
      ),
  });
  socket.start();
  // Re-check SSH and Claude every 10 minutes and say hello again, so the checklist stays truthful.
  const recheck = setInterval(() => {
    void Promise.all([checkSsh(config.sshAlias), checkClaude(config.claudePath)]).then(
      async ([ok, c]) => {
        sshOk = ok;
        claude = c;
        providerStatus = await checkProviders();
        socket.hello();
      },
    );
  }, 10 * 60_000);
  // ADR 0050: `junto key set` changes what Settings should show: re-check and say hello again.
  const onKeys = () =>
    void checkProviders().then((p) => {
      providerStatus = p;
      socket.hello();
    });
  watchFile(keysFile(), { interval: 2000 }, onKeys);
  await new Promise<void>((resolve) => {
    const stop = () => {
      unwatchFile(keysFile(), onKeys);
      clearInterval(recheck);
      socket.stop();
      resolve();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  return 0;
}
