import { z } from 'zod';

/**
 * Which `junto` binary a helper is running, so the server can tell it to update after the table
 * server is rebuilt from new code (the version number only changes on releases; the binary
 * changes on every rebuild). The server serves `/download/checksums.txt` for its own binaries.
 */
export const HelperTarget = z.enum(['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64']);
export type HelperTarget = z.infer<typeof HelperTarget>;

export const HelperBuild = z.object({
  target: HelperTarget,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type HelperBuild = z.infer<typeof HelperBuild>;

/** The binary's file name in /download and checksums.txt. */
export const helperBinaryName = (target: HelperTarget): string => `junto-${target}`;

/** The target for a platform/arch, or null where no binary is built. */
export function helperTarget(platform: string, arch: string): HelperTarget | null {
  const os = platform === 'darwin' ? 'darwin' : platform === 'linux' ? 'linux' : null;
  const cpu = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'x64' : null;
  return os && cpu ? `${os}-${cpu}` : null;
}

/** `sha256sum` output (`<hex>  <name>` per line) → name → hex. Junk lines are ignored. */
export function parseChecksums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    const m = /^([0-9a-f]{64}) [ *]?(\S+)$/.exec(line.trim());
    if (m) out.set(m[2]!, m[1]!);
  }
  return out;
}

/**
 * Should this helper run `junto update`? Compares the binary itself when both sides know it, else
 * the version (old helpers, helpers run from source, a server without binaries). Unknown → false.
 */
export function helperUpdateAvailable(o: {
  build: HelperBuild | null;
  version: string | null;
  serverVersion: string;
  checksums: Map<string, string> | null;
}): boolean {
  const want = o.build && o.checksums?.get(helperBinaryName(o.build.target));
  if (o.build && want) return want !== o.build.sha256;
  return o.version !== null && o.version !== o.serverVersion;
}
