import { promises as fs } from 'node:fs';
import { assertOpenedInside, O, PathError, resolveInside } from './safe-path';

export async function readTailSafe(
  baseReal: string,
  rel: string,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean } | null> {
  let fh: fs.FileHandle;
  try {
    const p = await resolveInside(baseReal, rel);
    fh = await fs.open(p, O.O_RDONLY | O.O_NOFOLLOW | O.O_NONBLOCK);
  } catch (e) {
    if (e instanceof PathError) return null;
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ELOOP' || code === 'ENOTDIR') return null;
    throw e;
  }
  try {
    await assertOpenedInside(fh, baseReal);
    const st = await fh.stat();
    if (!st.isFile()) return null;
    const start = Math.max(0, st.size - maxBytes);
    const buf = Buffer.alloc(st.size - start);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    return { text: buf.subarray(0, bytesRead).toString('utf8'), truncated: start > 0 };
  } catch (e) {
    if (e instanceof PathError) return null;
    throw e;
  } finally {
    await fh.close().catch(() => {});
  }
}
