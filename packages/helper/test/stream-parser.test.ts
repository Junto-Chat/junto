import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  blockedReason,
  clipOutput,
  createClaudeLineParser,
  parseLine,
  type ClaudeEvent,
} from '../src/claude/stream-parser';

// Real output recorded from Claude Code 2.1.330 (PLAN step 6.1).
const replay = (name: string): ClaudeEvent[] =>
  readFileSync(join(import.meta.dirname, 'fixtures', `${name}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap(parseLine);

describe('stream parser (real fixtures)', () => {
  it('plain answer: init, deltas, final text, result', () => {
    const ev = replay('simple');
    expect(ev[0]).toMatchObject({ type: 'init' });
    expect(
      ev
        .filter((e) => e.type === 'delta')
        .map((e) => (e as { text: string }).text)
        .join(''),
    ).toBe(
      ev.find((e) => e.type === 'text')!.type === 'text'
        ? (ev.find((e) => e.type === 'text') as { text: string }).text
        : '',
    );
    const result = ev.at(-1)!;
    expect(result).toMatchObject({ type: 'result', isError: false, subtype: 'success' });
    expect((result as { costUsd?: number }).costUsd).toBeGreaterThan(0);
    // ADR 0047: the run's cache traffic, for the usage view.
    expect(result).toMatchObject({ cacheReadTokens: 2348, cacheWriteTokens: 3441 });
  });

  it('allowed ssh tool call: tool_start then its result, matched by id', () => {
    const ev = replay('ssh');
    const start = ev.find((e) => e.type === 'tool_start') as Extract<
      ClaudeEvent,
      { type: 'tool_start' }
    >;
    expect(start).toMatchObject({
      name: 'Bash',
      input: { command: "ssh junto-fixture-ws 'echo hi'" },
    });
    const result = ev.find((e) => e.type === 'tool_result') as Extract<
      ClaudeEvent,
      { type: 'tool_result' }
    >;
    expect(result.id).toBe(start.id);
    expect(result.output).toContain('Could not resolve hostname');
    expect(result.isError).toBe(true);
    expect(blockedReason(result.output)).toBeNull();
    expect(ev.at(-1)).toMatchObject({ type: 'result', isError: false });
  });

  it('denied tool call: the hook block is recognised with its reason', () => {
    const ev = replay('denied');
    const start = ev.find((e) => e.type === 'tool_start') as Extract<
      ClaudeEvent,
      { type: 'tool_start' }
    >;
    expect(start.input.command).toBe('ls -la');
    const result = ev.find((e) => e.type === 'tool_result') as Extract<
      ClaudeEvent,
      { type: 'tool_result' }
    >;
    expect(blockedReason(result.output)).toBe(
      `Only "ssh junto-fixture-ws '<command>'" is allowed.`,
    );
  });

  it('resumed turn reports the same session id as its init', () => {
    const ev = replay('resumed');
    const init = ev.find((e) => e.type === 'init') as { sessionId: string };
    expect((ev.at(-1) as { sessionId: string }).sessionId).toBe(init.sessionId);
  });

  it('keeps cached tokens in context size across partial usage updates', () => {
    const parse = createClaudeLineParser();
    const out = [
      {
        type: 'stream_event',
        event: {
          type: 'message_start',
          message: { usage: { input_tokens: 30, cache_creation_input_tokens: 100 } },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'message_delta',
          usage: { cache_read_input_tokens: 500, output_tokens: 10 },
        },
      },
      {
        type: 'result',
        subtype: 'success',
        usage: { input_tokens: 30, cache_creation_input_tokens: 100, cache_read_input_tokens: 500 },
      },
    ].flatMap((event) => parse(JSON.stringify(event)));
    expect(out.at(-1)).toMatchObject({
      inputTokens: 30,
      cacheWriteTokens: 100,
      cacheReadTokens: 500,
      contextTokens: 640,
    });
  });

  it('bad --resume: a single error result', () => {
    expect(replay('bad-resume')).toEqual([
      expect.objectContaining({ type: 'result', isError: true, subtype: 'error_during_execution' }),
    ]);
  });

  it('ignores malformed and unknown lines', () => {
    expect(parseLine('not json')).toEqual([]);
    expect(parseLine('{"type":"rate_limit_event"}')).toEqual([]);
    expect(
      parseLine(
        '{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"..."}]}}',
      ),
    ).toEqual([]);
  });

  it('clips long output to head and tail', () => {
    const s = 'a'.repeat(5000) + 'b'.repeat(5000);
    const c = clipOutput(s, 100);
    expect(c.startsWith('a'.repeat(100))).toBe(true);
    expect(c.endsWith('b'.repeat(100))).toBe(true);
    expect(c).toContain('9800 characters not shown');
  });
});
