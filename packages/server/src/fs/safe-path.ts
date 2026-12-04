import { constants, promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import { TableSlug } from '@junto/shared';

/**
 * Safe paths inside /workspace (SPEC §9.5, PLAN step 3.1). Everything under /workspace is
 * controlled by the AIs: any path component may be a symlink to /data or /, and may be swapped
 * between our check and our use. So:
 *   1. check the table folder itself is a real directory (assertTableRoot)
 *   2. resolve user paths with realpath and require them to stay inside (resolveInside)
 *   3. open with O_NOFOLLOW, then ask the kernel what we really opened (assertOpenedInside)
 */
export class PathError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
  ) {
    super(message);
  }
}

export const isInside = (root: string, p: string): boolean =>
  p === root || p.startsWith(root + path.sep);

async function assertRealDir(p: string): Promise<string> {
  let st: Stats;
  try {
    st = await fs.lstat(p); // lstat: does NOT follow symlinks
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT')
      throw new PathError('folder does not exist', 404);
    throw e;
  }
  if (!st.isDirectory()) throw new PathError('folder is not a real directory', 409);
  if ((await fs.realpath(p)) !== p) throw new PathError('folder moved', 409);
  return p;
}

/** The table folder must be a real directory directly under the workspace, never a symlink. */
export async function assertTableRoot(workspaceDir: string, slug: string): Promise<string> {
  if (!TableSlug.safeParse(slug).success) throw new PathError('bad slug');
  const wsReal = await fs.realpath(workspaceDir);
  return assertRealDir(path.join(wsReal, slug));
}

/** Same guard for /workspace/.junto-runtime (and a sub-folder of it). */
export async function assertRuntimeDir(workspaceDir: string, ...sub: string[]): Promise<string> {
  const wsReal = await fs.realpath(workspaceDir);
  let p = await assertRealDir(path.join(wsReal, '.junto-runtime'));
  for (const s of sub) {
    if (!/^[a-z0-9-]+$/.test(s)) throw new PathError('bad runtime folder');
    p = await assertRealDir(path.join(p, s));
  }
  return p;
}

/** Normalise a client path ("", ".", "a/b", "/a/b/") to a relative path, or throw. */
export function cleanRel(rel: string): string {
  if (rel.includes('\0')) throw new PathError('invalid path');
  if (rel.length > 4096) throw new PathError('path too long');
  if (path.isAbsolute(rel) || rel.startsWith('\\')) throw new PathError('path must be relative');
  const trimmed = rel.replace(/\/+$/, '');
  return trimmed === '.' ? '' : trimmed;
}

/** True if any segment is `.git` (any case): never written, renamed, deleted or listed. */
export function touchesGit(rel: string): boolean {
  return rel.split('/').some((seg) => seg.toLowerCase() === '.git');
}

/**
 * Resolve a path relative to the (already guarded) table root, following symlinks in the part
 * that exists, and refuse anything that ends up outside the table.
 */
export async function resolveInside(rootReal: string, rel: string): Promise<string> {
  const clean = cleanRel(rel);
  const lexical = path.resolve(rootReal, clean);
  if (!isInside(rootReal, lexical)) throw new PathError('path is outside the table');
  let existing = lexical;
  const tail: string[] = [];
  for (;;) {
    let real: string;
    try {
      real = await fs.realpath(existing);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e;
      if (existing === rootReal) throw new PathError('table folder missing', 404);
      tail.unshift(path.basename(existing));
      existing = path.dirname(existing);
      continue;
    }
    const full = path.join(real, ...tail);
    if (!isInside(rootReal, full)) throw new PathError('symlink points outside the table');
    return full;
  }
}

/**
 * After opening, check what the kernel actually opened (defeats swap-after-check races).
 * Linux only: production runs on Linux; macOS dev skips it.
 */
export async function assertOpenedInside(fh: fs.FileHandle, rootReal: string): Promise<void> {
  if (process.platform !== 'linux') return;
  const real = await fs.readlink(`/proc/self/fd/${fh.fd}`);
  if (!isInside(rootReal, real)) {
    await fh.close();
    throw new PathError('path escaped the table while opening');
  }
}

export const O = constants;
