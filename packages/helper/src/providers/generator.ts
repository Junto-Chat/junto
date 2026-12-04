import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { OpenRouterKind } from '@junto/shared';
import type { AgentEvent, Launch, Parser, TurnOptions } from './types';

/**
 * ADR 0050: a generator AI's turn is this helper's own `junto gen openrouter`, which prints one JSON line
 * per step. Its files land in the scratch folder's `generated/` and go up like Codex's images.
 */
export const GENERATED_DIR = 'generated';

export type GenLine = { gen: true } & (
  | { type: 'status'; text: string }
  | { type: 'done'; files: string[]; text?: string; costUsd?: number }
  | { type: 'error'; error: string }
);
/** One line of `junto gen` output (the marker comes first, so a parser can tell it from opencode's). */
export const genLine = (e: Omit<GenLine, 'gen'> & Record<string, unknown>): string =>
  JSON.stringify({ gen: true, ...e });

export function generatorLaunch(o: TurnOptions, kind: OpenRouterKind, model: string): Launch {
  const [command, ...rest] = o.hookCommand;
  return {
    command: command!,
    args: [
      ...rest,
      'gen',
      'openrouter',
      '--kind',
      kind,
      '--model',
      model,
      '--out',
      path.join(o.cwd, GENERATED_DIR),
    ],
    // A handoff has no request: the generator keeps no conversation, so it just says so.
    stdin: o.request ?? '',
  };
}

export function createGeneratorParser(): Parser {
  let done = false;
  const result = (error: string | null, text: string | null, costUsd?: number): AgentEvent => ({
    type: 'result',
    isError: error !== null,
    subtype: error === null ? 'success' : 'error',
    result: error ?? text,
    sessionId: null,
    numTurns: 1,
    ...(costUsd !== undefined ? { costUsd } : {}),
  });
  return {
    line(l) {
      let e: GenLine;
      try {
        e = JSON.parse(l) as GenLine;
      } catch {
        return [];
      }
      if (e.type === 'status') return [];
      if (e.type === 'error') {
        done = true;
        return [result(e.error, null)];
      }
      if (e.type === 'done') {
        done = true;
        const names = e.files.map((f) => `\`${path.basename(f)}\``);
        const text =
          [e.text?.trim(), names.length ? `Made ${names.join(', ')}.` : '']
            .filter(Boolean)
            .join('\n\n') || 'Done.';
        return [{ type: 'delta', text }, { type: 'text', text }, result(null, text, e.costUsd)];
      }
      return [];
    },
    end: () => (done ? [] : [result('The generator stopped without a result.', null)]),
  };
}

/** The files the generator saved this turn, oldest first. */
export async function generatedFiles(cwd: string, sinceMs: number): Promise<string[]> {
  const dir = path.join(cwd, GENERATED_DIR);
  const found: { file: string; mtime: number }[] = [];
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const file = path.join(dir, name);
    const st = await stat(file).catch(() => null);
    if (st?.isFile() && st.mtimeMs >= sinceMs) found.push({ file, mtime: st.mtimeMs });
  }
  return found.sort((a, b) => a.mtime - b.mtime).map((f) => f.file);
}
