import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { shq } from '../claude/args';
import { compareVersions } from '../claude/version';
import type { AgentEvent, Parser, Provider, TurnOptions } from './types';

const run = promisify(execFile);

/** Gemini refuses heredocs (redirection) outside the quotes, so scripts travel inside them. */
export function geminiScripts(alias: string): string {
  return [
    'GEMINI CLI NOTE',
    'Here, heredocs and redirects outside the single quotes are refused. Put the whole script inside',
    "the single quotes, writing a single quote as '\\''. For example:",
    `ssh ${alias} 'cd /workspace/x && cat > notes.txt <<EOF`,
    'any text',
    "EOF'",
  ].join('\n');
}

/** The Gemini CLI version whose flags, events, hooks and policies this adapter was written against. */
export const MIN_GEMINI_VERSION = '0.71.0';

/**
 * Two locks, so Gemini can only run `ssh <alias> …` (and `junto git|deploy`), like Claude Code:
 * 1. A system-level BeforeTool hook (system settings count as trusted) that runs our own guard, the
 *    same one Claude Code's PreToolUse hook runs: the exact single-quoted shapes, nothing expanded locally.
 * 2. An admin-tier policy (over any user policy): every tool denied except shell commands starting with
 *    `ssh <alias> ` or `junto `, with no command substitution, as a backstop if the hook didn't run.
 */
export function geminiSettings(
  hookCommand: string[],
  alias: string,
  { model, effort }: Pick<TurnOptions, 'model' | 'effort'> = {},
): string {
  const command = [...hookCommand, 'hook', 'pretooluse', '--alias', alias, '--format', 'gemini']
    .map(shq)
    .join(' ');
  return JSON.stringify(
    {
      ...(model && effort
        ? {
            modelConfigs: {
              customOverrides: [
                {
                  match: { model },
                  modelConfig: {
                    generateContentConfig: {
                      thinkingConfig: { thinkingLevel: effort.toUpperCase() },
                    },
                  },
                },
              ],
            },
          }
        : {}),
      hooks: {
        BeforeTool: [
          {
            matcher: '.*',
            hooks: [{ type: 'command', name: 'junto-guard', command, timeout: 15000 }],
          },
        ],
      },
    },
    null,
    2,
  );
}

export function geminiPolicy(alias: string): string {
  const deny = `Junto: only "ssh ${alias} '<command>'" (and junto git / junto deploy) may run. Work on the room's workspace over ssh.`;
  return [
    '# Written by the junto helper for each turn (ADR 0045). Admin tier: user policies cannot override it.',
    '[[rule]]',
    'toolName = "*"',
    'decision = "deny"',
    'priority = 900',
    `denyMessage = ${JSON.stringify(deny)}`,
    '',
    '[[rule]]',
    'toolName = "run_shell_command"',
    `commandPrefix = [${JSON.stringify(`ssh ${alias} `)}, "junto git ", "junto deploy"]`,
    'decision = "allow"',
    'priority = 999',
    '# No allowRedirection / allowCommandSubstitution: Gemini refuses commands that use them.',
    '',
  ].join('\n');
}

type Raw = {
  type?: string;
  session_id?: string;
  role?: string;
  content?: string;
  delta?: boolean;
  tool_name?: string;
  tool_id?: string;
  parameters?: Record<string, unknown>;
  status?: string;
  output?: string;
  error?: { type?: string; message?: string };
  stats?: {
    duration_ms?: number;
    input_tokens?: number;
    total_tokens?: number;
    output_tokens?: number;
    tool_calls?: number;
  };
};

/**
 * Gemini CLI's `--output-format stream-json`: init, message (assistant deltas), tool_use, tool_result,
 * error, result. It has no "finished text block" event, so a block ends at the next tool call or the end.
 */
export function createGeminiParser(): Parser {
  let sessionId: string | null = null;
  let block = '';
  const endBlock = (): AgentEvent[] => {
    const text = block.trim();
    block = '';
    return text ? [{ type: 'text', text }] : [];
  };
  const line = (line: string): AgentEvent[] => {
    let e: Raw;
    try {
      e = JSON.parse(line) as Raw;
    } catch {
      return [];
    }
    switch (e.type) {
      case 'init':
        if (typeof e.session_id !== 'string') return [];
        sessionId = e.session_id;
        return [{ type: 'init', sessionId }];
      case 'message':
        if (e.role !== 'assistant' || typeof e.content !== 'string') return [];
        block += e.content;
        return [{ type: 'delta', text: e.content }];
      case 'tool_use': {
        const shell = e.tool_name === 'run_shell_command';
        return [
          ...endBlock(),
          {
            type: 'tool_start',
            id: e.tool_id ?? 'tool',
            name: shell ? 'Bash' : (e.tool_name ?? 'tool'),
            input: shell ? { command: e.parameters?.command } : (e.parameters ?? {}),
          },
        ];
      }
      case 'tool_result': {
        const failed = e.status === 'error';
        return [
          {
            type: 'tool_result',
            id: e.tool_id ?? 'tool',
            output: failed ? (e.error?.message ?? e.output ?? 'error') : (e.output ?? ''),
            isError: failed,
          },
        ];
      }
      case 'result': {
        const ok = e.status === 'success';
        return [
          ...endBlock(),
          {
            type: 'result',
            isError: !ok,
            subtype: ok ? 'success' : (e.error?.type ?? 'error'),
            result: ok ? null : (e.error?.message ?? null),
            sessionId,
            ...(e.stats?.duration_ms !== undefined ? { durationMs: e.stats.duration_ms } : {}),
            ...(e.stats?.input_tokens !== undefined ? { inputTokens: e.stats.input_tokens } : {}),
            // The headless result reports totals across the turn, an estimate for multi-step turns.
            ...(e.stats?.total_tokens !== undefined ? { contextTokens: e.stats.total_tokens } : {}),
            ...(e.stats?.output_tokens !== undefined
              ? { outputTokens: e.stats.output_tokens }
              : {}),
          },
        ];
      }
      default:
        return [];
    }
  };
  return { line, end: () => endBlock() };
}

const SETTINGS = '.gemini/settings.json';
const POLICY = 'junto-gemini-policy.toml';

/** Gemini CLI (Google): `gemini -p … -o stream-json`, locked by a trusted hook and an admin policy. */
export const geminiProvider: Provider = {
  id: 'gemini',
  label: 'Gemini CLI',
  defaultCommand: 'gemini',
  launch: (o) => ({
    // The turn is the prompt argument; Gemini adds stdin to it, so stdin stays empty.
    args: [
      '--prompt',
      o.prompt,
      '--output-format',
      'stream-json',
      ...(o.resume ? ['--resume', o.sessionId] : ['--session-id', o.sessionId]),
      '--admin-policy',
      path.join(o.cwd, POLICY),
      '--approval-mode',
      'default',
      '--skip-trust',
      ...(o.model ? ['--model', o.model] : []),
    ],
    files: {
      // Our instructions, as the folder's context file (it adds to Gemini's own system prompt), plus how
      // to send scripts under the policy above.
      'GEMINI.md': `${o.systemPrompt}\n\n${geminiScripts(o.alias)}`,
      [SETTINGS]: geminiSettings(o.hookCommand, o.alias, o),
      [POLICY]: geminiPolicy(o.alias),
    },
    stdin: '',
  }),
  createParser: createGeminiParser,
  async check(command) {
    let version: string | null;
    try {
      const { stdout } = await run(command, ['--version'], { timeout: 15_000 });
      version = /(\d+\.\d+\.\d+)/.exec(stdout)?.[1] ?? null;
    } catch {
      return {
        ok: false,
        version: null,
        problem: `Gemini CLI isn't installed (or not at ${command}).`,
      };
    }
    if (!version || compareVersions(version, MIN_GEMINI_VERSION) < 0)
      return {
        ok: false,
        version,
        problem: `Gemini CLI ${version ?? '?'} is too old: update to ${MIN_GEMINI_VERSION} or later.`,
      };
    const signedIn =
      !!process.env.GEMINI_API_KEY ||
      !!process.env.GOOGLE_API_KEY ||
      !!process.env.GOOGLE_GENAI_USE_VERTEXAI ||
      existsSync(path.join(homedir(), '.gemini', 'oauth_creds.json'));
    return signedIn
      ? { ok: true, version }
      : {
          ok: false,
          version,
          problem: 'Gemini CLI is not signed in: run `gemini` once to sign in.',
        };
  },
  sessionMissing: (stderr, result) =>
    /session.*not found|no (previous )?session|could not find session/i.test(
      `${stderr}\n${result?.result ?? ''}`,
    ),
};
