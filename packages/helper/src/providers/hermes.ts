import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { compareVersions } from '../claude/version';
import { keySet } from '../keys';
import type { AgentEvent, Parser, Provider } from './types';

const run = promisify(execFile);

/** The Hermes Agent version whose flags, hooks and quiet output this adapter was written against. */
export const MIN_HERMES_VERSION = '0.19.0';
/** Our Hermes home for a run, inside the scratch folder (its sessions live here too). */
const HOME = '.hermes-home';
/**
 * Only the terminal (guarded: `ssh <alias> …` and `junto git|deploy`) and Hermes's own image and video
 * tools. Its file, code and browser tools would act on the laptop, not the workspace.
 */
export const HERMES_TOOLSETS = 'terminal,image_gen,video_gen';
const MEDIA = /\.(png|jpe?g|webp|gif|mp4|webm|mov)$/i;

/** The person's own Hermes home (sign-ins, .env keys, config). */
export const realHermesHome = () => process.env.HERMES_HOME ?? path.join(homedir(), '.hermes');

/** One shell word, for Hermes's `shlex.split` of a hook command. */
const shq = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * Hermes's config for a run: the person's own config.yaml (models, image provider, fallbacks) minus any
 * hooks of theirs (those would run on the laptop), plus our `pre_tool_call` hook running the guard.
 */
export function hermesConfig(own: string, hookCommand: string[], alias: string): string {
  const lines = own.split('\n');
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const top = /^([A-Za-z_][\w-]*):/.exec(line);
    if (top) skipping = top[1] === 'hooks' || top[1] === 'hooks_auto_accept';
    if (!skipping) kept.push(line);
  }
  const argv = [...hookCommand, 'hook', 'pretooluse', '--alias', alias, '--format', 'hermes'];
  const base = kept.join('\n').trimEnd();
  return `${base ? `${base}\n\n` : ''}# Added by Junto for this AI's turns (ADR 0050).
hooks:
  pre_tool_call:
    - command: ${JSON.stringify(argv.map(shq).join(' '))}
      timeout: 30
hooks_auto_accept: true
`;
}

/** `hermes chat -q … -Q`: stdout is the final answer; stderr ends with `session_id: <id>`. */
export function createHermesParser(): Parser {
  const lines: string[] = [];
  let ended = false;
  return {
    line(l) {
      lines.push(l);
      return [];
    },
    end(): AgentEvent[] {
      if (ended) return [];
      ended = true;
      const text = lines.join('\n').trim();
      return [
        ...(text
          ? ([
              { type: 'delta', text },
              { type: 'text', text },
            ] as AgentEvent[])
          : []),
        {
          type: 'result',
          isError: false,
          subtype: 'success',
          result: text || null,
          sessionId: null,
        },
      ];
    },
  };
}

export function hermesSessionLine(line: string): AgentEvent[] {
  const m = /^session_id:\s*(\S+)\s*$/.exec(line.trim());
  return m ? [{ type: 'init', sessionId: m[1]! }] : [];
}

/** Images and videos Hermes's tools saved this turn (in its home's cache), oldest first. */
export async function hermesMadeFiles(cwd: string, sinceMs: number): Promise<string[]> {
  const found: { file: string; mtime: number }[] = [];
  for (const sub of ['images', 'videos']) {
    const dir = path.join(cwd, HOME, 'cache', sub);
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!MEDIA.test(name)) continue;
      const file = path.join(dir, name);
      const st = await stat(file).catch(() => null);
      if (st?.isFile() && st.mtimeMs >= sinceMs) found.push({ file, mtime: st.mtimeMs });
    }
  }
  return found.sort((a, b) => a.mtime - b.mtime).map((f) => f.file);
}

/** Hermes Agent (Nous Research): `hermes chat -q`, guarded by our `pre_tool_call` hook. */
export const hermesProvider: Provider = {
  id: 'hermes',
  label: 'Hermes Agent',
  defaultCommand: 'hermes',
  launch(o) {
    const own = realHermesHome();
    let config = '';
    try {
      config = readFileSync(path.join(own, 'config.yaml'), 'utf8');
    } catch {
      // No config of their own: Hermes's defaults.
    }
    return {
      args: [
        'chat',
        '-q',
        o.prompt,
        '-Q',
        '--source',
        'tool',
        '--accept-hooks',
        '--no-restore-cwd',
        '-t',
        HERMES_TOOLSETS,
        ...(o.resume ? ['--resume', o.sessionId] : []),
        ...(o.model ? ['-m', o.model] : []),
      ],
      env: {
        HERMES_HOME: path.join(o.cwd, HOME),
        HERMES_ACCEPT_HOOKS: '1',
        // No one is at a terminal to approve commands: our hook is the boundary.
        HERMES_YOLO_MODE: '1',
      },
      files: {
        'AGENTS.md': o.systemPrompt,
        [`${HOME}/config.yaml`]: hermesConfig(config, o.hookCommand, o.alias),
      },
      links: {
        [`${HOME}/.env`]: path.join(own, '.env'),
        [`${HOME}/auth.json`]: path.join(own, 'auth.json'),
      },
      stdin: '',
    };
  },
  createParser: createHermesParser,
  stderrEvents: hermesSessionLine,
  fatalStderr: (line) => (/^Error: /.test(line.trim()) ? line.trim().slice(7, 500) : null),
  madeFiles: hermesMadeFiles,
  async check(command) {
    let version: string | null;
    try {
      const { stdout } = await run(command, ['--version'], { timeout: 20_000 });
      version = /v?(\d+\.\d+\.\d+)/.exec(stdout)?.[1] ?? null;
    } catch {
      return {
        ok: false,
        version: null,
        problem: `Hermes Agent isn't installed (or not at ${command}): pip install hermes-agent.`,
      };
    }
    if (!version || compareVersions(version, MIN_HERMES_VERSION) < 0)
      return {
        ok: false,
        version,
        problem: `Hermes Agent ${version ?? '?'} is too old: update to ${MIN_HERMES_VERSION} or later (hermes update).`,
      };
    const own = realHermesHome();
    const signedIn =
      existsSync(path.join(own, 'auth.json')) ||
      existsSync(path.join(own, '.env')) ||
      keySet('hermes') === true;
    return signedIn
      ? { ok: true, version }
      : {
          ok: false,
          version,
          problem: 'Hermes Agent has no sign-in: run `hermes setup` or `junto key set <provider>`.',
        };
  },
  sessionMissing: (stderr) => /session .*not found|no session/i.test(stderr),
};
