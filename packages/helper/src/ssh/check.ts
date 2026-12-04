import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { sshBlock, upsertBlock } from './config-block';

/** `ssh -o BatchMode=yes -o ConnectTimeout=10 <alias> true` (Tailscale SSH: no keys). */
export function checkSsh(alias: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', alias, 'true'],
      { timeout: 20_000 },
      (err) => resolve(!err),
    );
  });
}

/** Write the managed block into ~/.ssh/config (back up the original once). */
export async function writeSshConfig(
  alias: string,
  workspaceHost: string,
  home = homedir(),
): Promise<string> {
  const dir = path.join(home, '.ssh');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await mkdir(path.join(home, '.junto', 'ssh'), { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'config');
  const existing = await readFile(file, 'utf8').catch(() => null);
  if (existing !== null && !(await stat(`${file}.junto-backup`).catch(() => null))) {
    await copyFile(file, `${file}.junto-backup`);
  }
  await writeFile(file, upsertBlock(existing ?? '', sshBlock(alias, workspaceHost)), {
    mode: 0o600,
  });
  await chmod(file, 0o600);
  return file;
}
