import { afterEach, describe, expect, it, vi } from 'vitest';
import { say, spin } from '../src/os/spinner';

const sink = (isTTY: boolean) => {
  const writes: string[] = [];
  return { out: { isTTY, write: (s: string) => (writes.push(s), true) }, writes };
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('spinner', () => {
  it('animates in a terminal, shows the elapsed time on slow steps, and clears its line', async () => {
    vi.useFakeTimers();
    vi.stubEnv('CI', '');
    vi.stubEnv('NO_SPINNER', '');
    const { out, writes } = sink(true);
    let t = 0;
    const done = spin(
      'Waiting for the room app',
      async (s) => {
        await vi.advanceTimersByTimeAsync(160);
        t = 4000;
        s.set('Waiting for the workspace');
        await vi.advanceTimersByTimeAsync(80);
        return 42;
      },
      { out, now: () => t },
    );
    expect(await done).toBe(42);
    expect(writes[0]).toBe('\r\x1b[2K⠋ Waiting for the room app');
    expect(writes).toContain('\r\x1b[2K⠙ Waiting for the room app');
    expect(writes.at(-2)).toBe('\r\x1b[2K⠸ Waiting for the workspace (4 s)');
    expect(writes.at(-1)).toBe('\r\x1b[2K'); // cleared when done
  });

  it('prints lines above a running spinner', async () => {
    vi.stubEnv('CI', '');
    vi.stubEnv('NO_SPINNER', '');
    const { out, writes } = sink(true);
    await spin(
      'Working',
      () => {
        say('✓ step one', out);
        return Promise.resolve();
      },
      { out, now: () => 0 },
    );
    expect(writes.slice(1, 4)).toEqual(['\r\x1b[2K', '✓ step one\n', '\r\x1b[2K⠋ Working']);
  });

  it('is a plain line when not in a terminal, and still returns or throws', async () => {
    const { out, writes } = sink(false);
    await expect(
      spin('Downloading', () => Promise.reject(new Error('offline')), { out }),
    ).rejects.toThrow('offline');
    expect(writes).toEqual(['Downloading…\n']);
  });
});
