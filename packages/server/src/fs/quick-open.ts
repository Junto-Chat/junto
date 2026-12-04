import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const MAX_QUICK_OPEN_FILES = 50_000;

/**
 * All files for quick-open: `rg --files` in the (guarded) table root. ripgrep doesn't follow
 * symlinks unless asked, respects .gitignore, and gets a minimal env and no config file.
 */
export function listFilesRg(rootReal: string): Promise<{ files: string[]; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'rg',
      ['--files', '--hidden', '--no-config', '--no-messages', '--glob', '!.git', '--sort', 'path'],
      {
        cwd: rootReal,
        env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/nonexistent', LANG: 'C.UTF-8' },
        shell: false,
      },
    );
    const files: string[] = [];
    let buf = '';
    let truncated = false;
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const l of lines) {
        if (files.length >= MAX_QUICK_OPEN_FILES) {
          truncated = true;
          child.kill('SIGKILL');
          return;
        }
        if (l) files.push(l.replace(/^\.\//, ''));
      }
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      // ripgrep is in the app image; dev machines may not have it.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') walkFiles(rootReal).then(resolve, reject);
      else reject(e);
    });
    child.on('close', () => {
      clearTimeout(timer);
      if (buf && files.length < MAX_QUICK_OPEN_FILES) files.push(buf.replace(/^\.\//, ''));
      resolve({ files, truncated });
    });
  });
}

const SKIP = new Set(['.git', 'node_modules', '.venv', '__pycache__']);

/** Fallback without ripgrep: walk the tree, never following symlinks. Doesn't read .gitignore. */
async function walkFiles(rootReal: string): Promise<{ files: string[]; truncated: boolean }> {
  const files: string[] = [];
  const stack = [''];
  while (stack.length > 0) {
    const rel = stack.pop()!;
    const entries = await fs
      .readdir(path.join(rootReal, rel), { withFileTypes: true })
      .catch(() => []);
    for (const d of entries) {
      const p = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory() && !SKIP.has(d.name)) stack.push(p);
      else if (d.isFile()) {
        files.push(p);
        if (files.length >= MAX_QUICK_OPEN_FILES) return { files: files.sort(), truncated: true };
      }
    }
  }
  return { files: files.sort(), truncated: false };
}
