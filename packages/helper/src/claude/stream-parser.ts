import { z } from 'zod';

/** Internal events from Claude Code's `--output-format stream-json` (fixtures in test/fixtures). */
export type ClaudeEvent =
  | { type: 'init'; sessionId: string }
  | { type: 'delta'; text: string }
  | { type: 'text'; text: string }
  | { type: 'tool_start'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; id: string; output: string; isError: boolean }
  | {
      type: 'result';
      isError: boolean;
      subtype: string;
      result: string | null;
      sessionId: string | null;
      costUsd?: number;
      numTurns?: number;
      durationMs?: number;
      /** Whole run: input apart from separately reported cache reads and writes. */
      inputTokens?: number;
      outputTokens?: number;
      /** Whole run: input read from the prompt cache (cheap) and written to it (dearer than plain input). */
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      contextTokens?: number;
    };

// Lenient schemas: unknown fields pass through untouched, unknown event types are ignored.
const Init = z.object({
  type: z.literal('system'),
  subtype: z.literal('init'),
  session_id: z.string(),
});
const StreamDelta = z.object({
  type: z.literal('stream_event'),
  event: z.object({
    type: z.literal('content_block_delta'),
    delta: z.object({ type: z.literal('text_delta'), text: z.string() }),
  }),
});
const Block = z.union([
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('tool_use'),
    id: z.string(),
    name: z.string(),
    input: z.record(z.string(), z.unknown()).default({}),
  }),
  z.object({ type: z.string() }),
]);
const Usage = z.object({
  input_tokens: z.number().optional(),
  cache_creation_input_tokens: z.number().optional(),
  cache_read_input_tokens: z.number().optional(),
  output_tokens: z.number().optional(),
});
const Assistant = z.object({
  type: z.literal('assistant'),
  parent_tool_use_id: z.string().nullish(),
  message: z.object({ content: z.array(Block), usage: Usage.optional() }),
});
const StreamUsage = z.object({
  type: z.literal('stream_event'),
  parent_tool_use_id: z.string().nullish(),
  event: z.discriminatedUnion('type', [
    z.object({ type: z.literal('message_start'), message: z.object({ usage: Usage.optional() }) }),
    z.object({ type: z.literal('message_delta'), usage: Usage }),
  ]),
});

type UsageFields = z.infer<typeof Usage>;
type Meter = { usage: UsageFields; context?: number | undefined };
function measure(meter: Meter, usage: UsageFields, reset = false): void {
  meter.usage = reset ? usage : { ...meter.usage, ...usage };
  const {
    input_tokens: input,
    cache_read_input_tokens: read,
    cache_creation_input_tokens: write,
    output_tokens: output,
  } = meter.usage;
  // Context size includes cached input even though the run's new input count is separate.
  if (input !== undefined || read !== undefined || write !== undefined) {
    meter.context = (input ?? 0) + (read ?? 0) + (write ?? 0) + (output ?? 0);
  } else {
    meter.context = undefined;
  }
}
const ToolResult = z.object({
  type: z.literal('tool_result'),
  tool_use_id: z.string(),
  content: z
    .union([z.string(), z.array(z.object({ type: z.string(), text: z.string().optional() }))])
    .optional(),
  is_error: z.boolean().optional(),
});
const User = z.object({
  type: z.literal('user'),
  message: z.object({ content: z.union([z.string(), z.array(z.unknown())]) }),
});
const Result = z.object({
  type: z.literal('result'),
  subtype: z.string(),
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  session_id: z.string().optional(),
  total_cost_usd: z.number().optional(),
  num_turns: z.number().optional(),
  duration_ms: z.number().optional(),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      cache_read_input_tokens: z.number().optional(),
      cache_creation_input_tokens: z.number().optional(),
    })
    .partial()
    .optional(),
});

/** Parse one stdout line into zero or more events. Malformed lines yield nothing. */
export function parseLine(line: string): ClaudeEvent[] {
  return parseClaudeLine(line);
}

export function createClaudeLineParser(): (line: string) => ClaudeEvent[] {
  const meter: Meter = { usage: {} };
  return (line) => parseClaudeLine(line, meter);
}

function parseClaudeLine(line: string, meter?: Meter): ClaudeEvent[] {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return [];
  }
  const init = Init.safeParse(raw);
  if (init.success) return [{ type: 'init', sessionId: init.data.session_id }];
  const delta = StreamDelta.safeParse(raw);
  if (delta.success) return [{ type: 'delta', text: delta.data.event.delta.text }];
  const asst = Assistant.safeParse(raw);
  if (asst.success) {
    if (meter && !asst.data.parent_tool_use_id && asst.data.message.usage) {
      measure(meter, asst.data.message.usage, true);
    }
    const out: ClaudeEvent[] = [];
    for (const b of asst.data.message.content) {
      if (b.type === 'text' && 'text' in b) out.push({ type: 'text', text: b.text });
      else if (b.type === 'tool_use' && 'id' in b) {
        const t = b as { id: string; name: string; input: Record<string, unknown> };
        out.push({ type: 'tool_start', id: t.id, name: t.name, input: t.input });
      }
    }
    return out;
  }
  const user = User.safeParse(raw);
  if (user.success && Array.isArray(user.data.message.content)) {
    const out: ClaudeEvent[] = [];
    for (const c of user.data.message.content) {
      const r = ToolResult.safeParse(c);
      if (!r.success) continue;
      const content = r.data.content;
      const output =
        typeof content === 'string' ? content : (content ?? []).map((p) => p.text ?? '').join('\n');
      out.push({
        type: 'tool_result',
        id: r.data.tool_use_id,
        output,
        isError: r.data.is_error ?? false,
      });
    }
    return out;
  }
  if (meter) {
    const stream = StreamUsage.safeParse(raw);
    if (stream.success && !stream.data.parent_tool_use_id) {
      const event = stream.data.event;
      if (event.type === 'message_start') measure(meter, event.message.usage ?? {}, true);
      else measure(meter, event.usage);
      return [];
    }
  }
  const res = Result.safeParse(raw);
  if (res.success) {
    const r = res.data;
    return [
      {
        type: 'result',
        isError: r.is_error ?? r.subtype !== 'success',
        subtype: r.subtype,
        result: r.result ?? null,
        sessionId: r.session_id ?? null,
        ...(r.total_cost_usd !== undefined ? { costUsd: r.total_cost_usd } : {}),
        ...(r.num_turns !== undefined ? { numTurns: r.num_turns } : {}),
        ...(r.duration_ms !== undefined ? { durationMs: r.duration_ms } : {}),
        ...(r.usage?.input_tokens !== undefined ? { inputTokens: r.usage.input_tokens } : {}),
        ...(r.usage?.output_tokens !== undefined ? { outputTokens: r.usage.output_tokens } : {}),
        ...(r.usage?.cache_read_input_tokens !== undefined
          ? { cacheReadTokens: r.usage.cache_read_input_tokens }
          : {}),
        ...(r.usage?.cache_creation_input_tokens !== undefined
          ? { cacheWriteTokens: r.usage.cache_creation_input_tokens }
          : {}),
        ...(meter?.context !== undefined ? { contextTokens: meter.context } : {}),
      },
    ];
  }
  return [];
}

/** A denied tool call, as Claude Code reports a PreToolUse hook block. */
export function blockedReason(output: string): string | null {
  // Claude Code: "PreToolUse:Bash hook error: …"; Codex: "Command blocked by PreToolUse hook: …".
  const m =
    /PreToolUse:\w+ hook error: (?:\[[^\]]*\]: )?([\s\S]*)/.exec(output) ??
    /blocked by PreToolUse hook: ([\s\S]*)/.exec(output);
  return m ? m[1]!.trim() : null;
}

/** Keep the first and last `half` characters of long tool output. */
export function clipOutput(s: string, half = 4096): string {
  return s.length <= half * 2
    ? s
    : `${s.slice(0, half)}\n…(${s.length - half * 2} characters not shown)…\n${s.slice(-half)}`;
}
