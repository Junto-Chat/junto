import { readFile } from 'node:fs/promises';

export type Limits = { memoryMax: string | null; cpuMax: string | null; pidsMax: string | null };

/** The app container's own limits from its cgroup (the app can't see Docker, ADR 0019). */
export async function ownLimits(base = '/sys/fs/cgroup'): Promise<Limits> {
  const read = (f: string) =>
    readFile(`${base}/${f}`, 'utf8').then(
      (s) => s.trim(),
      () => null,
    );
  return {
    memoryMax: await read('memory.max'),
    cpuMax: await read('cpu.max'),
    pidsMax: await read('pids.max'),
  };
}
