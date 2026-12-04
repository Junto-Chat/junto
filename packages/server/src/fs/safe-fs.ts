import { promises as fs, type Dirent } from 'node:fs';
import path from 'node:path';
import { LIMITS, newId } from '@junto/shared';
import { assertOpenedInside, cleanRel, O, PathError, resolveInside, touchesGit } from './safe-path';

const BINARY_SNIFF_BYTES = 8 * 1024;
export const MAX_TREE_ENTRIES = 5_000;

export type FileRead =
  | { kind: 'text'; content: string; mtimeMs: number }
  | { kind: 'binary'; size: number }
  | { kind: 'tooLarge'; size: number };

export type TreeEntry = { name: string; type: 'file' | 'dir' | 'symlink' | 'other'; size?: number };

function mapErrno(e: unknown): never {
  const code = (e as NodeJS.ErrnoException).code;
  if (code === 'ENOENT' || code === 'ENOTDIR') throw new PathError('not found', 404);
  if (code === 'ELOOP') throw new PathError('symlinks are not followed');
  if (code === 'EEXIST' || code === 'ENOTEMPTY') throw new PathError('already exists', 409);
  if (code === 'EISDIR') throw new PathError('is a folder', 400);
  if (code === 'EACCES' || code === 'EPERM') throw new PathError('permission denied', 403);
  throw e;
}

function refuseGit(rel: string): void {
  if (touchesGit(cleanRel(rel)))
    throw new PathError('.git is managed by git, not the file API', 403);
}

function refuseRoot(rootReal: string, p: string): void {
  if (p === rootReal) throw new PathError('cannot change the table folder itself');
}

/** Open a file read-only without following a final symlink or blocking on a FIFO. */
async function openForRead(rootReal: string, rel: string): Promise<fs.FileHandle> {
  const p = await resolveInside(rootReal, rel);
  const fh = await fs.open(p, O.O_RDONLY | O.O_NOFOLLOW | O.O_NONBLOCK).catch(mapErrno);
  await assertOpenedInside(fh, rootReal);
  return fh;
}

/** Read a text file. >1 MB → tooLarge, NUL byte in the first 8 KB → binary. */
export async function readFileSafe(
  rootReal: string,
  rel: string,
  maxBytes: number = LIMITS.fileBytes,
): Promise<FileRead> {
  refuseGit(rel);
  const fh = await openForRead(rootReal, rel);
  try {
    const st = await fh.stat();
    if (st.isDirectory()) throw new PathError('is a folder');
    if (!st.isFile()) throw new PathError('not a regular file');
    if (st.size > maxBytes) return { kind: 'tooLarge', size: st.size };
    const buf = Buffer.alloc(st.size);
    const { bytesRead } = await fh.read(buf, 0, st.size, 0);
    const data = buf.subarray(0, bytesRead);
    if (data.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return { kind: 'binary', size: st.size };
    return { kind: 'text', content: data.toString('utf8'), mtimeMs: st.mtimeMs };
  } finally {
    await fh.close().catch(() => {});
  }
}

/**
 * Atomic write: temp file next to the target (O_EXCL|O_NOFOLLOW), check it's inside, write,
 * keep the old mode, rename over the target. Rename replaces a symlink rather than following it,
 * and readers never see half a file.
 */
export async function writeFileSafe(
  rootReal: string,
  rel: string,
  content: string | Buffer,
): Promise<{ mtimeMs: number }> {
  refuseGit(rel);
  if (Buffer.byteLength(content) > LIMITS.fileWriteBytes)
    throw new PathError('file too large', 413);
  const target = await resolveInside(rootReal, rel);
  refuseRoot(rootReal, target);
  let mode = 0o644;
  try {
    const st = await fs.lstat(target);
    if (st.isDirectory()) throw new PathError('is a folder');
    if (st.isFile()) mode = st.mode & 0o7777;
  } catch (e) {
    if (e instanceof PathError) throw e;
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const tmp = path.join(path.dirname(target), `.junto-tmp-${newId()}`);
  const fh = await fs
    .open(tmp, O.O_WRONLY | O.O_CREAT | O.O_EXCL | O.O_NOFOLLOW, mode)
    .catch(mapErrno);
  try {
    await assertOpenedInside(fh, rootReal);
    await fh.writeFile(content);
    await fh.chmod(mode);
  } catch (e) {
    await fh.close().catch(() => {});
    await fs.rm(tmp, { force: true });
    throw e;
  }
  await fh.close();
  try {
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    mapErrno(e);
  }
  const st = await fs.lstat(target);
  return { mtimeMs: st.mtimeMs };
}

/** Create a new empty file; fails if anything (even a dangling symlink) is already there. */
export async function createFileSafe(rootReal: string, rel: string): Promise<void> {
  refuseGit(rel);
  const target = await resolveInside(rootReal, rel);
  refuseRoot(rootReal, target);
  const fh = await fs
    .open(target, O.O_WRONLY | O.O_CREAT | O.O_EXCL | O.O_NOFOLLOW, 0o644)
    .catch(mapErrno);
  try {
    await assertOpenedInside(fh, rootReal);
  } catch (e) {
    await fs.rm(target, { force: true });
    throw e;
  }
  await fh.close();
}

export async function mkdirSafe(rootReal: string, rel: string): Promise<void> {
  refuseGit(rel);
  const target = await resolveInside(rootReal, rel);
  refuseRoot(rootReal, target);
  await fs.mkdir(target).catch(mapErrno); // not recursive: the parent must exist
}

/** Rename within the table. Refuses to overwrite. A symlink is moved, never followed. */
export async function renameSafe(rootReal: string, from: string, to: string): Promise<void> {
  refuseGit(from);
  refuseGit(to);
  // Resolve the parent folders only: renaming a symlink must move the link itself.
  const src = path.join(
    await resolveInside(rootReal, path.dirname(cleanRel(from))),
    path.basename(cleanRel(from)),
  );
  const dst = path.join(
    await resolveInside(rootReal, path.dirname(cleanRel(to))),
    path.basename(cleanRel(to)),
  );
  refuseRoot(rootReal, src);
  refuseRoot(rootReal, dst);
  await fs.lstat(src).catch(mapErrno);
  try {
    await fs.lstat(dst);
    throw new PathError('destination already exists', 409);
  } catch (e) {
    if (e instanceof PathError) throw e;
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  await fs.rename(src, dst).catch(mapErrno);
}

/** Delete a file or folder. A symlink is removed itself, never its target. */
export async function deleteSafe(rootReal: string, rel: string): Promise<void> {
  refuseGit(rel);
  const clean = cleanRel(rel);
  const target = path.join(
    await resolveInside(rootReal, path.dirname(clean)),
    path.basename(clean),
  );
  refuseRoot(rootReal, target);
  await fs.lstat(target).catch(mapErrno);
  // fs.rm uses lstat: it removes links without following them, also when recursing.
  await fs.rm(target, { recursive: true, force: false }).catch(mapErrno);
}

/** One folder level. `.git` hidden; symlinks reported, never followed. */
export async function listDirSafe(
  rootReal: string,
  rel: string,
): Promise<{ entries: TreeEntry[]; truncated: boolean }> {
  refuseGit(rel);
  const dir = await resolveInside(rootReal, rel);
  const fh = await fs.open(dir, O.O_RDONLY | O.O_DIRECTORY | O.O_NOFOLLOW).catch(mapErrno);
  let names: Dirent[];
  try {
    await assertOpenedInside(fh, rootReal);
    // Read the directory we opened (not the path, which may have been swapped since).
    const readPath = process.platform === 'linux' ? `/proc/self/fd/${fh.fd}` : dir;
    names = await fs.readdir(readPath, { withFileTypes: true });
  } finally {
    await fh.close().catch(() => {});
  }
  const visible = names.filter(
    (d) => d.name.toLowerCase() !== '.git' && !d.name.startsWith('.junto-tmp-'),
  );
  const truncated = visible.length > MAX_TREE_ENTRIES;
  const entries: TreeEntry[] = [];
  for (const d of visible.slice(0, MAX_TREE_ENTRIES)) {
    const type = d.isSymbolicLink()
      ? 'symlink'
      : d.isDirectory()
        ? 'dir'
        : d.isFile()
          ? 'file'
          : 'other';
    const entry: TreeEntry = { name: d.name, type };
    if (type === 'file') {
      const st = await fs.lstat(path.join(dir, d.name)).catch(() => null);
      if (st) entry.size = st.size;
    }
    entries.push(entry);
  }
  entries.sort((a, b) =>
    (a.type === 'dir') !== (b.type === 'dir')
      ? a.type === 'dir'
        ? -1
        : 1
      : a.name.localeCompare(b.name),
  );
  return { entries, truncated };
}
