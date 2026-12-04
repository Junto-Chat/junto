import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDeployPost } from '../src/broker/deploy-post';

// ADR 0028: deploy hooks on MagicDNS names that the container's DNS can't resolve.
let server: http.Server;
let port = 0;
const hits: { method?: string; host?: string }[] = [];
beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits.push({ method: req.method, host: req.headers.host });
    res.statusCode = 204;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('deploy POST', () => {
  it('falls back to the tailnet for *.ts.net names DNS cannot find, keeping the name', async () => {
    const asked: string[] = [];
    const post = createDeployPost((host) => {
      asked.push(host);
      return Promise.resolve('127.0.0.1');
    });
    const host = 'portainer.junto-test-nonexistent.ts.net';
    expect(await post(`http://${host}:${port}/api/stacks/webhooks/x`, false)).toBe(204);
    expect(asked).toEqual([host]);
    expect(hits.at(-1)).toEqual({ method: 'POST', host: `${host}:${port}` });
  });

  it('works directly with an IP, without asking the tailnet', async () => {
    const post = createDeployPost(() => Promise.reject(new Error('should not be called')));
    expect(await post(`http://127.0.0.1:${port}/hook`, true)).toBe(204);
  });

  it('does not use the tailnet for other names, and never echoes the URL', async () => {
    let asked = false;
    const post = createDeployPost(() => {
      asked = true;
      return Promise.resolve('127.0.0.1');
    });
    const err = await post(`http://secret-token.invalid:${port}/hook`, false).catch(
      (e: Error) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain('secret-token');
    expect(asked).toBe(false);
  });

  it('says so when the tailnet does not know the name either', async () => {
    const post = createDeployPost(() => Promise.resolve(null));
    await expect(
      post(`http://nope.junto-test-nonexistent.ts.net:${port}/x`, false),
    ).rejects.toThrow('not on the tailnet');
  });
});
