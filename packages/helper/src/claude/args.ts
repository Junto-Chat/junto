import type { AgentEffort } from '@junto/shared';

/** Shell-quote one argument for a POSIX shell (the hook command line is run by a shell). */
export function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The PreToolUse hook settings: every tool call goes through `junto hook pretooluse` (ADR 0013). */
export function guardSettings(hookCommand: string[]): string {
  return JSON.stringify({
    hooks: {
      PreToolUse: [
        { matcher: '*', hooks: [{ type: 'command', command: hookCommand.map(shq).join(' ') }] },
      ],
    },
  });
}

/**
 * How to run this helper again as the hook: the compiled binary (M7) is just process.execPath;
 * in development it's node + its loader flags (tsx) + the CLI script.
 */
export function selfCommand(): string[] {
  const script = process.argv[1];
  const isNode = /(^|\/)node(\.exe)?$/.test(process.execPath) || process.execPath.endsWith('/bun');
  return isNode && script ? [process.execPath, ...process.execArgv, script] : [process.execPath];
}

/** The claude argv (ADR 0013). The prompt goes on stdin. Never --bare. */
export function buildClaudeArgs(o: {
  sessionId: string;
  resume: boolean;
  systemPrompt: string;
  alias: string;
  hookCommand: string[];
  model?: string | undefined;
  effort?: AgentEffort | undefined;
}): string[] {
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    ...(o.resume ? ['--resume', o.sessionId] : ['--session-id', o.sessionId]),
    '--append-system-prompt',
    o.systemPrompt,
    '--tools',
    'Bash',
    '--allowedTools',
    `Bash(ssh ${o.alias} *)`,
    // ADR 0028 broker commands (variadic flag: the next arg is another flag, so nothing is swallowed).
    'Bash(junto git *)',
    'Bash(junto deploy)',
    '--permission-mode',
    'dontAsk',
    '--strict-mcp-config',
    '--settings',
    guardSettings([...o.hookCommand, 'hook', 'pretooluse', '--alias', o.alias]),
    ...(o.model ? ['--model', o.model] : []),
    ...(o.effort ? ['--effort', o.effort] : []),
  ];
}
