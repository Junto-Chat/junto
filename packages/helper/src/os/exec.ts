import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export type ExecResult = { code: number; stdout: string; stderr: string };
/** Every external command `junto up`/`join` runs goes through this (tests pass a fake). */
export type Exec = (
  cmd: string,
  args: string[],
  opts?: { timeoutMs?: number; input?: string; env?: NodeJS.ProcessEnv },
) => Promise<ExecResult>;

export const realExec =
  (verbose = false): Exec =>
  (cmd, args, opts = {}) =>
    new Promise((resolve) => {
      if (verbose) process.stderr.write(`$ ${[cmd, ...args].join(' ')}\n`);
      const child = execFile(
        cmd,
        args,
        {
          timeout: opts.timeoutMs ?? 120_000,
          maxBuffer: 32 * 1024 * 1024,
          env: opts.env ?? process.env,
        },
        (err, stdout, stderr) => {
          const code = err
            ? typeof (err as { code?: unknown }).code === 'number'
              ? (err as { code: number }).code
              : 127
            : 0;
          resolve({ code, stdout: String(stdout), stderr: String(stderr) });
        },
      );
      if (opts.input !== undefined) child.stdin?.end(opts.input);
    });

/** Run a command attached to the terminal (docker builds, compose up): output streams to the user. */
export function execLive(cmd: string, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: 'inherit' });
    child.on('close', (c) => resolve(c ?? 1));
    child.on('error', () => resolve(127));
  });
}

/** Ask a question on the terminal (works under `curl | sh` because install.sh hands us /dev/tty). */
export async function ask(question: string, fallback = ''): Promise<string> {
  if (!process.stdin.isTTY) return fallback;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((r) =>
    rl.question(`${question}${fallback ? ` [${fallback}]` : ''} `, r),
  );
  rl.close();
  return answer.trim() || fallback;
}

export async function openUrl(exec: Exec, url: string): Promise<void> {
  await exec(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { timeoutMs: 10_000 });
}

/** Copy to the clipboard with whatever exists; false if nothing does. */
export async function copyToClipboard(exec: Exec, text: string): Promise<boolean> {
  const tools: [string, string[]][] =
    process.platform === 'darwin'
      ? [['pbcopy', []]]
      : [
          ['wl-copy', []],
          ['xclip', ['-selection', 'clipboard']],
          ['xsel', ['-b']],
        ];
  for (const [cmd, args] of tools) {
    if ((await exec(cmd, args, { input: text, timeoutMs: 5000 })).code === 0) return true;
  }
  return false;
}
