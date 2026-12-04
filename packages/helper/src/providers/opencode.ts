import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { compareVersions } from '../claude/version';
import type { AgentEvent, Parser, Provider } from './types';

const run = promisify(execFile);

/** The opencode version whose flags, config, plugin hook and JSON output this adapter was written against. */
export const MIN_OPENCODE_VERSION = '1.19.0';
/** Our agent in the generated config. */
const AGENT = 'junto';

/**
 * opencode's config for a turn (in the scratch folder, so it's the project config). An agent whose rules
 * come after opencode's defaults (the last match wins): everything denied, then only `ssh <alias> …` and
 * `junto git|deploy` allowed for bash. That leaves bash as its only tool (verified with 1.19.6: read,
 * edit, write, glob, grep, webfetch and the rest come out disabled). Our instructions go in through
 * `instructions`, which adds to opencode's own prompt.
 */
export function opencodeConfig(alias: string): string {
  return JSON.stringify(
    {
      $schema: 'https://opencode.ai/config.json',
      instructions: ['JUNTO.md'],
      agent: {
        [AGENT]: {
          description: 'A Junto table AI: works on the room workspace over ssh',
          mode: 'primary',
          permission: {
            '*': 'deny',
            bash: {
              '*': 'deny',
              [`ssh ${alias} *`]: 'allow',
              'junto git *': 'allow',
              'junto deploy': 'allow',
            },
          },
        },
      },
    },
    null,
    2,
  );
}

/**
 * The boundary for the exact command shape: a plugin whose `tool.execute.before` runs our own guard (the
 * one Claude Code's PreToolUse hook runs) and throws when it says no, so nothing is expanded, read or
 * written on the laptop. The permissions above only check the start of the command.
 */
export function opencodeGuardPlugin(hookCommand: string[], alias: string): string {
  const argv = JSON.stringify([
    ...hookCommand,
    'hook',
    'pretooluse',
    '--alias',
    alias,
    '--format',
    'gemini',
  ]);
  return `// Written by the junto helper for each turn (ADR 0045).
import { spawnSync } from 'node:child_process';
const ARGV = ${argv};
export const JuntoGuard = async () => ({
  'tool.execute.before': async (input, output) => {
    const args = (output && output.args) || {};
    const call = {
      tool_name: input.tool === 'bash' ? 'run_shell_command' : input.tool,
      tool_input: { command: args.command },
    };
    const r = spawnSync(ARGV[0], ARGV.slice(1), { input: JSON.stringify(call), encoding: 'utf8' });
    if (r.status !== 0) throw new Error((r.stderr || 'Blocked by Junto.').trim());
  },
});
`;
}

type Raw = {
  type?: string;
  sessionID?: string;
  part?: {
    type?: string;
    text?: string;
    tool?: string;
    callID?: string;
    id?: string;
    cost?: number;
    tokens?: {
      input?: number;
      output?: number;
      total?: number;
      cache?: { read?: number; write?: number };
    };
    state?: { status?: string; input?: Record<string, unknown>; output?: string; error?: string };
  };
  error?: { name?: string; data?: { message?: string } };
};

/**
 * `opencode run --format json`: every line has the sessionID; `text` once per finished block (no
 * streaming), `tool_use` once a tool has finished, `step_finish` with tokens and cost, `error`. There's
 * no result event: the end of output is the result.
 */
export function createOpencodeParser(): Parser {
  let sessionId: string | null = null;
  let error: string | null = null;
  let inputTokens = 0;
  let contextTokens: number | undefined;
  let outputTokens = 0;
  let cost = 0;
  let steps = 0;
  const line = (l: string): AgentEvent[] => {
    let e: Raw;
    try {
      e = JSON.parse(l) as Raw;
    } catch {
      return [];
    }
    const out: AgentEvent[] = [];
    if (!sessionId && typeof e.sessionID === 'string') {
      sessionId = e.sessionID;
      out.push({ type: 'init', sessionId });
    }
    const p = e.part;
    switch (e.type) {
      case 'text': {
        const text = p?.text?.trim();
        if (text) out.push({ type: 'delta', text }, { type: 'text', text });
        break;
      }
      case 'tool_use': {
        const id = p?.callID ?? p?.id ?? 'tool';
        const shell = p?.tool === 'bash';
        const failed = p?.state?.status === 'error';
        out.push(
          {
            type: 'tool_start',
            id,
            name: shell ? 'Bash' : (p?.tool ?? 'tool'),
            input: shell ? { command: p?.state?.input?.command } : (p?.state?.input ?? {}),
          },
          {
            type: 'tool_result',
            id,
            output: (failed ? p?.state?.error : p?.state?.output) ?? '',
            isError: failed,
          },
        );
        break;
      }
      case 'step_finish':
        steps++;
        inputTokens += p?.tokens?.input ?? 0;
        outputTokens += p?.tokens?.output ?? 0;
        if (p?.tokens) {
          const { total, input = 0, output = 0, cache } = p.tokens;
          contextTokens = total ?? input + output + (cache?.read ?? 0) + (cache?.write ?? 0);
        }
        cost += p?.cost ?? 0;
        break;
      case 'error': {
        error = e.error?.data?.message ?? e.error?.name ?? 'error';
        // Fatal (a sign-in or usage limit): say so now, so the helper can stop opencode retrying.
        out.push(result());
        break;
      }
    }
    return out;
  };
  const result = (): AgentEvent => ({
    type: 'result',
    isError: error !== null,
    subtype: error === null ? 'success' : 'error',
    result: error,
    sessionId,
    ...(steps > 0 ? { numTurns: steps, inputTokens, outputTokens, costUsd: cost } : {}),
    ...(contextTokens !== undefined ? { contextTokens } : {}),
  });
  let ended = false;
  return {
    line: (l) => (ended ? [] : line(l)),
    end: () => {
      if (ended || error !== null) return [];
      ended = true;
      return [result()];
    },
  };
}

/** Where opencode keeps sign-ins (it follows the XDG data folder on every OS). */
const authFile = () =>
  path.join(
    process.env.XDG_DATA_HOME ?? path.join(homedir(), '.local', 'share'),
    'opencode',
    'auth.json',
  );

/** opencode: `opencode run --format json --agent junto`, locked by its permissions and our guard plugin. */
export const opencodeProvider: Provider = {
  id: 'opencode',
  label: 'opencode',
  defaultCommand: 'opencode',
  launch: (o) => ({
    // opencode makes its own session ids: a new session is learned from the output, then resumed.
    args: [
      'run',
      // Errors only, on stderr: how we notice a fatal one (it retries silently otherwise).
      '--print-logs',
      '--log-level',
      'ERROR',
      '--format',
      'json',
      '--agent',
      AGENT,
      ...(o.resume ? ['--session', o.sessionId] : []),
      ...(o.model ? ['--model', o.model] : []),
      ...(o.effort ? ['--variant', o.effort] : []),
      o.prompt,
    ],
    files: {
      'opencode.json': opencodeConfig(o.alias),
      'JUNTO.md': o.systemPrompt,
      '.opencode/plugin/junto-guard.js': opencodeGuardPlugin(o.hookCommand, o.alias),
    },
    // opencode waits for stdin to close; the turn is the message argument.
    stdin: '',
  }),
  createParser: createOpencodeParser,
  stopAfterResult: true,
  async check(command) {
    let version: string | null;
    try {
      const { stdout } = await run(command, ['--version'], { timeout: 15_000 });
      version = /(\d+\.\d+\.\d+)/.exec(stdout)?.[1] ?? null;
    } catch {
      return {
        ok: false,
        version: null,
        problem: `opencode isn't installed (or not at ${command}).`,
      };
    }
    if (!version || compareVersions(version, MIN_OPENCODE_VERSION) < 0)
      return {
        ok: false,
        version,
        problem: `opencode ${version ?? '?'} is too old: update to ${MIN_OPENCODE_VERSION} or later (opencode upgrade).`,
      };
    const f = authFile();
    const signedIn = existsSync(f) && statSync(f).size > 2;
    return signedIn
      ? { ok: true, version }
      : {
          ok: false,
          version,
          problem:
            'opencode has no sign-in: run `opencode auth login` (its free models are rate-limited).',
        };
  },
  sessionMissing: (stderr) => /session not found/i.test(stderr),
  fatalStderr: opencodeFatal,
};

/** opencode logs a model error and retries; usage limits and bad sign-ins will never get better. */
export function opencodeFatal(line: string): string | null {
  const m = /level=ERROR .*message="stream error".*error\.error="([^"]*)"/.exec(line);
  if (!m) return null;
  return /limit|quota|credit|unauthori[sz]ed|forbidden|api key|auth|subscri/i.test(m[1]!)
    ? m[1]!.replace(/^AI_\w+Error: /, '')
    : null;
}
