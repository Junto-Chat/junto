import { execFile } from 'node:child_process';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { guardSettings } from '../claude/args';
import { compareVersions } from '../claude/version';
import type { AgentEvent, Parser, Provider } from './types';

const run = promisify(execFile);

/** The Codex CLI version whose flags, hooks and JSON events this adapter was written against. */
export const MIN_CODEX_VERSION = '0.172.0';

/** The person's own Codex home (sign-in, config). */
const realHome = () => process.env.CODEX_HOME ?? path.join(homedir(), '.codex');
/** Each agent's own Codex home in its scratch folder: our hook, plus links to the person's sign-in. */
const HOME = '.codex-home';

/**
 * Codex 0.172 has Claude-compatible PreToolUse hooks: it calls the shell tool `Bash` with
 * `tool_input.command`, takes our allow output as is, and blocks on exit 2 (verified on a signed-in laptop,
 * 2026-11-26). So our guard is its boundary, the same as for Claude Code, and like Claude it runs without
 * Codex's sandbox (which would get in the way of ssh's own files).
 */
export function codexHooks(hookCommand: string[], alias: string): string {
  return guardSettings([...hookCommand, 'hook', 'pretooluse', '--alias', alias]);
}

/** Codex runs commands as `bash -lc '<command>'`: show the command itself. */
export function unwrapShell(command: string): string {
  const m = /^(?:\S*\/)?(?:ba|z)?sh -l?c (['"])([\s\S]*)\1$/.exec(command.trim());
  if (!m) return command;
  return m[1] === "'" ? m[2]!.split(`'\\''`).join("'") : m[2]!.replace(/\\(["\\$`])/g, '$1');
}

type Item = {
  id?: string;
  type?: string;
  text?: string;
  command?: string;
  aggregated_output?: string;
  exit_code?: number | null;
  status?: string;
};
type Raw = {
  type?: string;
  thread_id?: string;
  item?: Item;
  usage?: {
    input_tokens?: number;
    cached_input_tokens?: number;
    cache_write_input_tokens?: number;
    output_tokens?: number;
  };
  error?: { message?: string };
  message?: string;
};

/**
 * `codex exec --json`: thread.started (the session id), item.started / item.completed for
 * command_execution and agent_message items, turn.completed (usage) or turn.failed. `error` events are
 * reconnect notices; a turn that gives up ends with turn.failed.
 */
export function createCodexParser(): Parser {
  let sessionId: string | null = null;
  let turns = 0;
  const line = (l: string): AgentEvent[] => {
    let e: Raw;
    try {
      e = JSON.parse(l) as Raw;
    } catch {
      return [];
    }
    const item = e.item;
    switch (e.type) {
      case 'thread.started':
        if (typeof e.thread_id !== 'string') return [];
        sessionId = e.thread_id;
        return [{ type: 'init', sessionId }];
      case 'item.started':
        if (item?.type !== 'command_execution') return [];
        return [
          {
            type: 'tool_start',
            id: item.id ?? 'cmd',
            name: 'Bash',
            input: { command: unwrapShell(item.command ?? '') },
          },
        ];
      case 'item.completed':
        if (item?.type === 'agent_message' && item.text?.trim()) {
          const text = item.text.trim();
          return [
            { type: 'delta', text },
            { type: 'text', text },
          ];
        }
        if (item?.type === 'command_execution')
          return [
            {
              type: 'tool_result',
              id: item.id ?? 'cmd',
              output: item.aggregated_output ?? '',
              isError: item.status !== 'completed' || (item.exit_code ?? 0) !== 0,
            },
          ];
        return [];
      case 'turn.completed': {
        turns++;
        const {
          input_tokens: input,
          cached_input_tokens: read,
          cache_write_input_tokens: write,
          output_tokens: output,
        } = e.usage ?? {};
        return [
          {
            type: 'result',
            isError: false,
            subtype: 'success',
            result: null,
            sessionId,
            numTurns: turns,
            // Codex includes cached input in its input total.
            ...(input !== undefined
              ? { inputTokens: Math.max(0, input - (read ?? 0) - (write ?? 0)) }
              : {}),
            ...(read !== undefined ? { cacheReadTokens: read } : {}),
            ...(write !== undefined ? { cacheWriteTokens: write } : {}),
            ...(output !== undefined ? { outputTokens: output } : {}),
          },
        ];
      }
      case 'turn.failed':
        return [
          {
            type: 'result',
            isError: true,
            subtype: 'error',
            result: e.error?.message ?? e.message ?? 'Codex turn failed',
            sessionId,
          },
        ];
      default:
        return [];
    }
  };
  return { line, end: () => [] };
}

/**
 * A command our guard blocked: Codex never starts a command item for it and only logs it, as
 * `… error=Command blocked by PreToolUse hook: <reason>. Command: <command>` (0.172, seen on a real run).
 */
export function codexBlocked(line: string, n: number): AgentEvent[] {
  const m = /error=Command blocked by PreToolUse hook: ([\s\S]*?)\.? Command: ([\s\S]*)$/.exec(
    line.trim(),
  );
  if (!m) return [];
  const id = `blocked-${n}`;
  return [
    { type: 'tool_start', id, name: 'Bash', input: { command: m[2]! } },
    {
      type: 'tool_result',
      id,
      output: `Command blocked by PreToolUse hook: ${m[1]!}`,
      isError: true,
    },
  ];
}

let blockedCount = 0;

/** Where Codex's built-in `image_gen` tool saves its images (inside the run's own Codex home). */
const IMAGES = 'generated_images';
const IMAGE_FILE = /\.(png|jpe?g|webp|gif)$/i;

/**
 * Codex's built-in image tool works with the ChatGPT sign-in (no API key). It saves into
 * `$CODEX_HOME/generated_images`, which the agent can't reach (it may only use ssh), so the helper
 * uploads them when the turn ends (ADR 0050).
 */
export const CODEX_IMAGE_NOTE =
  '\nUse image_gen with ChatGPT sign-in. Junto attaches images and copies them to generated/ at turn end.';

/** The images this turn made: new files under the run's generated_images, oldest first. */
export async function codexMadeFiles(cwd: string, sinceMs: number): Promise<string[]> {
  const dir = path.join(cwd, HOME, IMAGES);
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  const found: { file: string; mtime: number }[] = [];
  for (const e of entries) {
    if (!e.isFile() || !IMAGE_FILE.test(e.name)) continue;
    const file = path.join(e.parentPath, e.name);
    const st = await stat(file).catch(() => null);
    if (st && st.mtimeMs >= sinceMs) found.push({ file, mtime: st.mtimeMs });
  }
  return found.sort((a, b) => a.mtime - b.mtime).map((f) => f.file);
}

/** The exec JSON usage is cumulative. The last request size is in the saved thread. */
async function readContextTokens(cwd: string, sessionId: string): Promise<number | undefined> {
  const dir = path.join(cwd, HOME, 'sessions');
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const entry = entries.find((item) => item.isFile() && item.name.endsWith(`-${sessionId}.jsonl`));
  if (!entry) return;
  const file = await open(path.join(entry.parentPath, entry.name), 'r');
  try {
    const { size } = await file.stat();
    const buffer = Buffer.alloc(Math.min(size, 1024 * 1024));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, size - buffer.length);
    for (const line of buffer.toString('utf8', 0, bytesRead).split('\n').reverse()) {
      if (!line.includes('"token_count"')) continue;
      try {
        const event = JSON.parse(line) as {
          type?: string;
          payload?: { type?: string; info?: { last_token_usage?: { total_tokens?: number } } };
        };
        if (event.type !== 'event_msg' || event.payload?.type !== 'token_count') continue;
        const tokens = event.payload.info?.last_token_usage?.total_tokens;
        if (tokens && Number.isSafeInteger(tokens) && tokens > 0) return tokens;
      } catch {
        // The bounded read can begin partway through a record.
      }
    }
  } finally {
    await file.close();
  }
}

/** Codex CLI (OpenAI): `codex exec --json`, guarded by our PreToolUse hook. */
export const codexProvider: Provider = {
  id: 'codex',
  label: 'Codex',
  defaultCommand: 'codex',
  launch: (o) => {
    const flags = [
      '--json',
      '--skip-git-repo-check',
      // Our own hook, written for this turn: nothing for Codex to ask a person about.
      '--dangerously-bypass-hook-trust',
      '-c',
      'sandbox_mode="danger-full-access"',
      '-c',
      'approval_policy="never"',
      // The built-in image tool (ChatGPT sign-in): images are collected after the turn (ADR 0050).
      '-c',
      'features.image_generation=true',
      ...(o.model ? ['--model', o.model] : []),
      ...(o.effort ? ['-c', `model_reasoning_effort=${JSON.stringify(o.effort)}`] : []),
    ];
    const home = path.join(o.cwd, HOME);
    return {
      // The turn comes on stdin (`-`); Codex makes its own session ids.
      args: o.resume ? ['exec', 'resume', o.sessionId, ...flags, '-'] : ['exec', ...flags, '-'],
      env: { CODEX_HOME: home },
      files: {
        'AGENTS.md': o.systemPrompt + CODEX_IMAGE_NOTE,
        [`${HOME}/hooks.json`]: codexHooks(o.hookCommand, o.alias),
      },
      links: {
        // ADR 0050: in API-key mode CODEX_API_KEY signs in, so the ChatGPT sign-in stays out. A target
        // that doesn't exist removes the link an earlier subscription turn left (and makes none).
        [`${HOME}/auth.json`]:
          o.auth === 'apiKey' ? path.join(home, '.no-sign-in') : path.join(realHome(), 'auth.json'),
        [`${HOME}/config.toml`]: path.join(realHome(), 'config.toml'),
      },
    };
  },
  createParser: createCodexParser,
  readContextTokens,
  madeFiles: codexMadeFiles,
  stderrEvents: (line) => codexBlocked(line, ++blockedCount),
  async check(command) {
    let version: string | null;
    try {
      const { stdout } = await run(command, ['--version'], { timeout: 15_000 });
      version = /(\d+\.\d+\.\d+)/.exec(stdout)?.[1] ?? null;
    } catch {
      return { ok: false, version: null, problem: `Codex isn't installed (or not at ${command}).` };
    }
    if (!version || compareVersions(version, MIN_CODEX_VERSION) < 0)
      return {
        ok: false,
        version,
        problem: `Codex ${version ?? '?'} is too old: update to ${MIN_CODEX_VERSION} or later (codex update).`,
      };
    try {
      await run(command, ['login', 'status'], { timeout: 15_000 });
      return { ok: true, version };
    } catch {
      return { ok: false, version, problem: 'Codex is not signed in: run `codex login`.' };
    }
  },
  sessionMissing: (stderr, result) =>
    /no (rollout|session|conversation|thread) found|(session|thread|conversation) .*not found/i.test(
      `${stderr}\n${result?.result ?? ''}`,
    ),
};
