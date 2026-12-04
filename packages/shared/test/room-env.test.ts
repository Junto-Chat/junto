import { describe, expect, it } from 'vitest';
import { missingRoomEnv, parseRoomEnv, renderRoomEnv } from '../src/room-env';

describe('renderRoomEnv', () => {
  it('writes the keys junto up owns', () => {
    expect(renderRoomEnv({ hostname: 'junto-john', hostLogin: 'john@example.com' })).toBe(
      'JUNTO_HOSTNAME=junto-john\nJUNTO_HOST_LOGIN=john@example.com\n',
    );
  });

  it('rewrites owned keys and keeps everything else in order', () => {
    const existing = 'JUNTO_WS_MEM=4g\n# note\nJUNTO_HOST_LOGIN=old@example.com\nJUNTO_WS_CPUS=2\n';
    expect(renderRoomEnv({ hostname: 'h', hostLogin: 'new@example.com' }, existing)).toBe(
      'JUNTO_HOSTNAME=h\nJUNTO_HOST_LOGIN=new@example.com\nJUNTO_WS_MEM=4g\n# note\nJUNTO_WS_CPUS=2\n',
    );
  });

  it('refuses empty or multi-line values', () => {
    expect(() => renderRoomEnv({ hostname: 'h', hostLogin: '' })).toThrow(/JUNTO_HOST_LOGIN/);
    expect(() => renderRoomEnv({ hostname: 'h\nJUNTO_HOST_LOGIN=x', hostLogin: 'a' })).toThrow(
      /JUNTO_HOSTNAME/,
    );
  });
});

describe('parseRoomEnv', () => {
  it('reads KEY=value lines and skips comments and junk', () => {
    expect([...parseRoomEnv('# c\nA=1\n  B = 2\nC=x=y\n\nnot a line\n')]).toEqual([
      ['A', '1'],
      ['C', 'x=y'],
    ]);
  });
});

describe('missingRoomEnv', () => {
  it('lists required app variables that are missing or empty', () => {
    expect(
      missingRoomEnv({ TS_HOSTNAME: 'a', JUNTO_WS_HOSTNAME: 'a-ws', JUNTO_HOST_LOGIN: '' }),
    ).toEqual(['JUNTO_HOST_LOGIN']);
    expect(
      missingRoomEnv({ TS_HOSTNAME: 'a', JUNTO_WS_HOSTNAME: 'a-ws', JUNTO_HOST_LOGIN: 'j@x' }),
    ).toEqual([]);
  });
});
