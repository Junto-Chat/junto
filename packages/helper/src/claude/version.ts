import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** The Claude Code version the helper was built and tested against (CLAUDE.md: pin it). */
export const MIN_CLAUDE_VERSION = '2.1.330';

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export type ClaudeCheck = {
  ok: boolean;
  version: string | null;
  loggedIn: boolean;
  problem?: string;
};

/** `claude --version` and `claude auth status --json` (the F10.2 "verify in M7" item). */
export async function checkClaude(claudePath: string): Promise<ClaudeCheck> {
  let version: string | null;
  try {
    const { stdout } = await run(claudePath, ['--version'], { timeout: 15_000 });
    version = /(\d+\.\d+\.\d+)/.exec(stdout)?.[1] ?? null;
  } catch {
    return {
      ok: false,
      version: null,
      loggedIn: false,
      problem: `Claude Code isn't installed (or not at ${claudePath}).`,
    };
  }
  if (!version || compareVersions(version, MIN_CLAUDE_VERSION) < 0) {
    return {
      ok: false,
      version,
      loggedIn: false,
      problem: `Claude Code ${version ?? '?'} is too old: update to ${MIN_CLAUDE_VERSION} or later (claude update).`,
    };
  }
  try {
    const { stdout } = await run(claudePath, ['auth', 'status', '--json'], { timeout: 15_000 });
    const loggedIn = (JSON.parse(stdout) as { loggedIn?: boolean }).loggedIn === true;
    return loggedIn
      ? { ok: true, version, loggedIn }
      : {
          ok: false,
          version,
          loggedIn,
          problem: 'Claude Code is not signed in: run `claude` once to sign in.',
        };
  } catch {
    return {
      ok: false,
      version,
      loggedIn: false,
      problem: "Couldn't check Claude Code's sign-in: run `claude` once to sign in.",
    };
  }
}
