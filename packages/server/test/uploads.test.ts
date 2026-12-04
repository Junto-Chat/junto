import { existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Attachment, Message, Table } from '@junto/shared';
import { LIMITS } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { as, HOST, JOHN, makeApp, ORIGIN, STEF } from './helpers';

// ADR 0031: files and images in chat.
let app: FastifyInstance;
const john = as(JOHN);
const stef = as(STEF);
beforeEach(async () => (app = await makeApp()));
afterEach(async () => app.close());

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('rest-of-a-png'),
]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

const upload = (
  who: Record<string, string>,
  tableId: string,
  bytes: Buffer,
  name: string,
  mime = '',
) =>
  app.inject({
    method: 'POST',
    url: `/api/tables/${tableId}/uploads`,
    headers: {
      ...who,
      host: HOST,
      origin: ORIGIN,
      'content-type': 'application/octet-stream',
      'x-junto-filename': encodeURIComponent(name),
      'x-junto-mime': mime,
    },
    payload: bytes,
  });
const json = async <T>(req: ReturnType<typeof john>, status = 200): Promise<T> => {
  const r = await app.inject(req);
  expect(r.statusCode, r.body).toBe(status);
  return r.json<T>();
};
const until = async (f: () => boolean) => {
  for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(f()).toBe(true);
};
async function newTable(name = 'app') {
  const t = await json<Table>(john('POST', '/api/tables', { name }), 201);
  await until(() => app.services.tables.get(t.id)?.repo_status === 'ready');
  return t;
}

describe('uploads', () => {
  it('stores a PNG, recognised by its bytes, and serves it inline but sandboxed', async () => {
    const t = await newTable();
    const r = await upload(JOHN, t.id, PNG, '../../Screen Shot 1.png', 'image/png');
    expect(r.statusCode, r.body).toBe(201);
    const a = r.json<Attachment>();
    expect(a).toMatchObject({
      name: 'Screen_Shot_1.png',
      mime: 'image/png',
      image: true,
      size: PNG.length,
    });
    await json<Message>(
      john('POST', `/api/tables/${t.id}/messages`, { body: '', attachmentIds: [a.id] }),
      201,
    );
    const got = await app.inject(stef('GET', `/api/uploads/${a.id}`));
    expect(got.statusCode).toBe(200);
    expect(got.rawPayload.equals(PNG)).toBe(true);
    expect(got.headers['content-type']).toBe('image/png');
    expect(got.headers['content-disposition']).toMatch(/^inline;/);
    expect(got.headers['x-content-type-options']).toBe('nosniff');
    expect(got.headers['content-security-policy']).toContain('sandbox');
    expect((await app.inject(stef('GET', `/api/uploads/${a.id}?thumbnail=1`))).statusCode).toBe(
      404,
    );
  });

  it('serves a small cached preview for a public image while keeping the original bytes', async () => {
    const t = await newTable();
    const original = await sharp({
      create: { width: 1600, height: 800, channels: 3, background: '#7357ff' },
    })
      .png()
      .toBuffer();
    const a = (await upload(JOHN, t.id, original, 'large.png')).json<Attachment>();
    const url = `/api/uploads/${a.id}`;
    expect((await app.inject(stef('GET', `${url}?thumbnail=1`))).statusCode).toBe(404);
    await json<Message>(
      john('POST', `/api/tables/${t.id}/messages`, { body: '', attachmentIds: [a.id] }),
      201,
    );
    const previews = await Promise.all([
      app.inject(stef('GET', `${url}?thumbnail=1`)),
      app.inject(john('GET', `${url}?thumbnail=1`)),
    ]);
    for (const preview of previews) {
      expect(preview.statusCode).toBe(200);
      expect(preview.headers['content-type']).toBe('image/webp');
      expect(preview.headers['cache-control']).toContain('immutable');
      expect(preview.headers['content-security-policy']).toContain('sandbox');
      expect(preview.rawPayload.length).toBeLessThan(original.length);
      expect(await sharp(preview.rawPayload).metadata()).toMatchObject({ width: 448, height: 224 });
    }
    expect(previews[0].rawPayload).toEqual(previews[1].rawPayload);
    expect(
      readFileSync(join(app.services.config.dataDir, 'uploads', `${a.id}.thumb.webp`)),
    ).toEqual(previews[0].rawPayload);
    expect((await app.inject(stef('GET', url))).rawPayload).toEqual(original);
  });

  it('keeps private attachment bytes and previews visible only to the whisper owner', async () => {
    const t = await newTable();
    const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#2f7' } })
      .png()
      .toBuffer();
    const a = (await upload(JOHN, t.id, png, 'secret.png')).json<Attachment>();
    await json<Message>(
      john('POST', `/api/tables/${t.id}/whispers`, { body: '', attachmentIds: [a.id] }),
      201,
    );
    for (const query of ['', '?thumbnail=1']) {
      const url = `/api/uploads/${a.id}${query}`;
      const owner = await app.inject(john('GET', url));
      expect(owner.statusCode).toBe(200);
      expect(owner.headers['cache-control']).toBe('private, no-store');
      expect((await app.inject(stef('GET', url))).statusCode).toBe(404);
    }
  });

  it('never serves SVG (or anything not a raster image) inline, whatever its declared type', async () => {
    const t = await newTable();
    const a = (await upload(JOHN, t.id, SVG, 'logo.svg', 'image/svg+xml')).json<Attachment>();
    expect(a.image).toBe(false);
    const got = await app.inject(john('GET', `/api/uploads/${a.id}`));
    expect(got.headers['content-type']).toBe('application/octet-stream');
    expect(got.headers['content-disposition']).toMatch(/^attachment;/);
    expect((await app.inject(john('GET', `/api/uploads/${a.id}?thumbnail=1`))).statusCode).toBe(
      404,
    );
  });

  it('puts a copy in the workspace for the AIs', async () => {
    const t = await newTable();
    const a = (await upload(JOHN, t.id, PNG, 'shot.png')).json<Attachment>();
    const copy = join(
      app.services.config.workspaceDir,
      '.junto-runtime',
      'uploads',
      t.slug,
      `${a.id}-shot.png`,
    );
    expect(readFileSync(copy).equals(PNG)).toBe(true);
  });

  it('does not follow a symlink an AI planted in the uploads folder', async () => {
    const t = await newTable();
    const ws = app.services.config.workspaceDir;
    const outside = join(ws, '..', 'outside');
    mkdirSync(outside, { recursive: true });
    mkdirSync(join(ws, '.junto-runtime', 'uploads'), { recursive: true });
    symlinkSync(outside, join(ws, '.junto-runtime', 'uploads', t.slug));
    const r = await upload(JOHN, t.id, PNG, 'shot.png');
    expect(r.statusCode).toBe(201); // the chat still works …
    const a = r.json<Attachment>();
    expect(existsSync(join(outside, `${a.id}-shot.png`))).toBe(false); // … but nothing was written there
    expect(app.services.attachments.get(a.id)?.workspace_name).toBeNull();
  });

  it('rejects empty and oversized files, and raw bytes on any other route', async () => {
    const t = await newTable();
    expect((await upload(JOHN, t.id, Buffer.alloc(0), 'x')).statusCode).toBe(400);
    expect((await upload(JOHN, t.id, Buffer.alloc(LIMITS.uploadBytes + 1), 'big')).statusCode).toBe(
      413,
    );
    const other = await app.inject({
      method: 'POST',
      url: `/api/tables/${t.id}/messages`,
      headers: { ...JOHN, host: HOST, origin: ORIGIN, 'content-type': 'application/octet-stream' },
      payload: Buffer.from('{"body":"hi"}'),
    });
    expect(other.statusCode).toBe(415);
  });
});

describe('attachments on messages', () => {
  it('a message can be just attachments; each upload is used once, by its uploader, in its table', async () => {
    const t = await newTable();
    const a = (await upload(JOHN, t.id, PNG, 'shot.png')).json<Attachment>();
    const m = await json<Message>(
      john('POST', `/api/tables/${t.id}/messages`, { body: '', attachmentIds: [a.id] }),
      201,
    );
    expect(m.meta?.attachments).toEqual([a]);
    expect(
      (
        await app.inject(
          john('POST', `/api/tables/${t.id}/messages`, { body: 'again', attachmentIds: [a.id] }),
        )
      ).statusCode,
    ).toBe(400);

    const b = (await upload(JOHN, t.id, PNG, 'b.png')).json<Attachment>();
    expect(
      (
        await app.inject(
          stef('POST', `/api/tables/${t.id}/messages`, { body: 'mine', attachmentIds: [b.id] }),
        )
      ).statusCode,
    ).toBe(400);
    const t2 = await newTable('other');
    expect(
      (
        await app.inject(
          john('POST', `/api/tables/${t2.id}/messages`, { body: 'x', attachmentIds: [b.id] }),
        )
      ).statusCode,
    ).toBe(400);
    expect(
      (await app.inject(john('POST', `/api/tables/${t.id}/messages`, { body: '  ' }))).statusCode,
    ).toBe(400);
  });
});
