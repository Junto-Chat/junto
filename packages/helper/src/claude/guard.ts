import { BrokerBranch } from '@junto/shared';

/**
 * The PreToolUse guard (SPEC §7, ADR 0013). The only accepted shapes, as the WHOLE command:
 *   ssh <alias> '<remote command>'
 *   ssh <alias> '<remote command>' <<'DELIM'
 *   …lines…
 *   DELIM
 * plus the broker commands (ADR 0028), run locally by the `junto` CLI as the owner:
 *   junto git fetch | junto git pull | junto git push [<branch>] | junto deploy
 *   junto git pr <branch> '<title>' ['<body>']   (ADR 0055)
 *   junto git pr-edit <number> ['<title>' ['<body>']]
 * '<remote command>' = single-quoted pieces joined by \' (the '\'' idiom). Single quotes mean
 * nothing is expanded locally: no $(…), no `…`, no $VAR, no globs. When in doubt, deny: Claude
 * reads the reason and retries in the allowed form.
 */
const SQ = String.raw`'[^']*'(?:\\''[^']*')*`;

/** `junto git …` / `junto deploy`: fixed words, plus a branch name restricted to [A-Za-z0-9._/-]. */
const BROKER = /^junto (?:git (?:fetch|pull|push(?: ([^\s]+))?)|deploy)$/;

/** `junto git pr`: a branch, then a title and optional body, single-quoted like a remote command. */
const PULL_REQUEST = new RegExp(`^junto git pr ([^\\s]+) ${SQ}(?: ${SQ})?$`);
const PULL_REQUEST_EDIT = new RegExp(`^junto git pr-edit [1-9][0-9]{0,8}(?: ${SQ}){0,2}$`);

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export type GuardResult = { ok: true } | { ok: false; reason: string };

export function denyReason(alias: string): string {
  return [
    `Only "ssh ${alias} '<command>'" is allowed, as the whole command: no local commands, pipes,`,
    'redirects, ssh options or double quotes outside the single quotes.',
    'For anything with quotes or several lines (file writes, edits, scripts), send a script on stdin',
    'so nothing needs escaping. Delimiters go at the start of their own lines:',
    `ssh ${alias} 'bash -s' <<'JUNTO'`,
    'cd <repo>',
    "cat > path/to/file <<'FILE'",
    '...any content, any quotes...',
    'FILE',
    'JUNTO',
    'For fetch, pull, push, pull requests or deploy, run one of these on its own, NOT via ssh:',
    'junto git fetch | junto git pull | junto git push [<branch>] | junto deploy',
    "junto git pr <branch> '<title>' '<body>' (the body may span lines; write an apostrophe as '\\'')",
    "junto git pr-edit <number> '<title>' '<body>' (number alone shows the current text; read it before replacing it)",
  ].join('\n');
}

export function checkCommand(command: string, alias: string): GuardResult {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(alias)) return { ok: false, reason: 'invalid alias' };
  const cmd = command.replace(/\s+$/, '');
  const a = escapeRegExp(alias);

  if (PULL_REQUEST_EDIT.test(cmd)) return { ok: true };
  const broker = BROKER.exec(cmd) ?? PULL_REQUEST.exec(cmd);
  if (broker) {
    const branch = broker[1];
    if (branch === undefined || BrokerBranch.safeParse(branch).success) return { ok: true };
    return { ok: false, reason: `Not a valid branch name: ${branch.slice(0, 100)}` };
  }

  // Simple form: the whole command (it may span lines inside the quotes) matches.
  if (new RegExp(`^ssh ${a} ${SQ}$`, 's').test(cmd)) return { ok: true };

  // Heredoc form: first line = ssh … '<cmd>' <<'D', last line = D, and no middle line equals D
  // (otherwise bash would end the heredoc early and run the rest LOCALLY).
  const lines = cmd.split('\n');
  const head = new RegExp(`^ssh ${a} (${SQ}) <<'([A-Za-z_][A-Za-z0-9_]*)'$`);
  const m = head.exec(lines[0] ?? '');
  const delim = m?.[2];
  if (
    delim &&
    lines.length >= 2 &&
    lines[lines.length - 1] === delim &&
    !lines.slice(1, -1).includes(delim)
  ) {
    return { ok: true };
  }
  return { ok: false, reason: denyReason(alias) };
}

/**
 * Hook stdout for an allowed call (ADR 0024). An explicit "allow", not just exit 0: otherwise Claude
 * Code's own "ask" heuristics (e.g. a quoted newline followed by a `#` line) still apply, and in
 * dontAsk mode "ask" becomes a silent denial with no reason Claude can act on. The guard above is
 * the boundary; deny rules from the user's own settings still apply.
 */
export function allowOutput(): string {
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      permissionDecisionReason: 'junto guard: single-quoted ssh to the room workspace',
    },
  });
}

/** Gemini CLI's BeforeTool hook (ADR 0045): an explicit allow, in its format. */
export function geminiAllowOutput(): string {
  return JSON.stringify({ decision: 'allow' });
}

/**
 * Decide a pre-tool hook call. Only the shell tool (Claude Code's Bash, Gemini CLI's
 * run_shell_command), and only the shapes above.
 */
export function checkToolUse(input: unknown, alias: string): GuardResult {
  const o = (input ?? {}) as { tool_name?: unknown; tool_input?: { command?: unknown } };
  if (o.tool_name !== 'Bash' && o.tool_name !== 'run_shell_command') {
    return {
      ok: false,
      reason: `Only the Bash tool is available, and only for "ssh ${alias} '<command>'".`,
    };
  }
  if (typeof o.tool_input?.command !== 'string') return { ok: false, reason: denyReason(alias) };
  return checkCommand(o.tool_input.command, alias);
}

/** The remote command inside `ssh <alias> '…'` (for "ran: …" summaries), or null. */
export function remoteCommand(command: string, alias: string): string | null {
  const m = new RegExp(`^ssh ${escapeRegExp(alias)} (${SQ})`, 's').exec(command);
  if (!m) return null;
  return m[1]!.split(`'\\''`).join("'").replace(/^'|'$/g, '');
}
