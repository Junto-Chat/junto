import { buildClaudeArgs } from '../claude/args';
import { createClaudeLineParser } from '../claude/stream-parser';
import { checkClaude } from '../claude/version';
import type { Provider } from './types';

/**
 * ADR 0047: command output goes into the session and is re-sent on every later request, so keep it
 * shorter than Claude Code's default (30,000 characters, cut in the middle). Your own value wins.
 */
export const BASH_OUTPUT_LIMIT = '15000';

/** Claude Code: `claude -p --output-format stream-json`, guarded by our PreToolUse hook (ADR 0013). */
export const claudeProvider: Provider = {
  id: 'claude',
  label: 'Claude Code',
  defaultCommand: 'claude',
  launch: (o) => ({
    args: buildClaudeArgs({
      sessionId: o.sessionId,
      resume: o.resume,
      systemPrompt: o.systemPrompt,
      alias: o.alias,
      hookCommand: o.hookCommand,
      model: o.model,
      effort: o.effort,
    }),
    env: { BASH_MAX_OUTPUT_LENGTH: process.env.BASH_MAX_OUTPUT_LENGTH ?? BASH_OUTPUT_LIMIT },
  }),
  createParser: () => ({ line: createClaudeLineParser(), end: () => [] }),
  async check(command) {
    const c = await checkClaude(command);
    return { ok: c.ok, version: c.version, ...(c.problem ? { problem: c.problem } : {}) };
  },
  sessionMissing: (stderr, result) =>
    result?.subtype === 'error_during_execution' && /No conversation found/i.test(stderr),
};
