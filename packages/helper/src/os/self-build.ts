import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { helperTarget, type HelperBuild } from '@junto/shared';

/**
 * The `junto` binary this process runs from: its target and SHA-256, the same as the server's
 * checksums.txt line for it. Null when running from source (node/bun/tsx) or on an unsupported
 * platform. Hash once at startup: after `junto update` swaps the file, the running code is still
 * the old one until the helper restarts.
 */
export async function selfBuild(
  execPath = process.execPath,
  platform: string = process.platform,
  arch: string = process.arch,
): Promise<HelperBuild | null> {
  if (!path.basename(execPath).startsWith('junto')) return null;
  const target = helperTarget(platform, arch);
  if (!target) return null;
  try {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(execPath)) hash.update(chunk as Buffer);
    return { target, sha256: hash.digest('hex') };
  } catch {
    return null;
  }
}
