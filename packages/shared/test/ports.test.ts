import { describe, expect, it } from 'vitest';
import { describePort } from '../src';

describe('describePort', () => {
  const p = (
    port: number,
    process: string | null,
    session: string | null = null,
    address = '0.0.0.0',
  ) => ({
    port,
    address,
    process,
    session,
  });
  it('names well-known services by process or port, and says they are not web pages', () => {
    expect(describePort(p(5432, 'postgres', null, '127.0.0.1'))).toEqual({
      name: 'PostgreSQL',
      web: false,
      localOnly: true,
    });
    expect(describePort(p(6380, 'redis-server'))).toEqual({
      name: 'Redis',
      web: false,
      localOnly: false,
    });
    expect(describePort(p(8025, null))).toEqual({ name: 'MailHog', web: true, localOnly: false });
  });
  it('names dev servers after their tmux session purpose, else the process', () => {
    expect(describePort(p(8000, 'python', 'sam-devserver'))).toEqual({
      name: 'devserver (sam)',
      web: true,
      localOnly: false,
    });
    expect(describePort(p(5173, 'node', null, '[::1]'))).toEqual({
      name: 'node',
      web: true,
      localOnly: true,
    });
    expect(describePort(p(9999, null)).name).toBe('port 9999');
  });
});
