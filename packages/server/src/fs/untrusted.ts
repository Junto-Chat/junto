import { readFileSafe } from './safe-fs';
import { PathError } from './safe-path';

/**
 * The ONLY way the app reads AI-controlled files that aren't user-opened (setup logs,
 * ports.json, heartbeat.json, .junto/config.yaml). Never fs.readFile a path under /workspace:
 * if output.log were a symlink to /data/secrets/token.key, a naive read would post the key.
 * Returns null when the file is missing, not a regular text file, or too large.
 */
export async function readUntrusted(
  baseReal: string,
  rel: string,
  maxBytes: number,
): Promise<string | null> {
  try {
    const r = await readFileSafe(baseReal, rel, maxBytes);
    return r.kind === 'text' ? r.content : null;
  } catch (e) {
    if (e instanceof PathError) return null;
    throw e;
  }
}

/** Read the last `maxBytes` of an untrusted log (e.g. setup output), symlink-safe. */
export { readTailSafe } from './tail';
