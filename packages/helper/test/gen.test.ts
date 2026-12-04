import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fileStem, generate, genVideo } from '../src/gen/openrouter';

type Call = { url: string; init?: RequestInit };
function fakeFetch(responses: Record<string, () => Response>, calls: Call[] = []) {
  return ((url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, ...(init ? { init } : {}) });
    const key = Object.keys(responses).find((k) => u.includes(k));
    return Promise.resolve(key ? responses[key]!() : new Response('not found', { status: 404 }));
  }) as typeof fetch;
}
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

describe('OpenRouter generators (ADR 0050)', () => {
  it('names files after the prompt', () => {
    expect(fileStem('A red panda, astronaut!', 5)).toBe('a-red-panda-astronaut-5');
    expect(fileStem('???', 5)).toBe('generated-5');
  });

  it('saves images from the Images API', async () => {
    const out = await mkdtemp(path.join(tmpdir(), 'gen-'));
    const calls: Call[] = [];
    const f = fakeFetch(
      {
        '/images': () =>
          json({
            data: [{ b64_json: Buffer.from('PNG').toString('base64') }],
            usage: { cost: 0.04 },
          }),
      },
      calls,
    );
    const r = await generate('image', {
      model: 'm/img',
      prompt: 'cat',
      outDir: out,
      key: 'K',
      fetchFn: f,
    });
    expect(r.costUsd).toBe(0.04);
    expect(await readFile(r.files[0]!, 'utf8')).toBe('PNG');
    expect(path.extname(r.files[0]!)).toBe('.png');
    expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBe('Bearer K');
  });

  it('falls back to chat completions for chat models that make images', async () => {
    const out = await mkdtemp(path.join(tmpdir(), 'gen-'));
    const f = fakeFetch({
      '/images': () => json({ error: { message: 'not an image model' } }, 400),
      '/chat/completions': () =>
        json({
          choices: [
            {
              message: {
                content: 'Here you go',
                images: [
                  {
                    image_url: {
                      url: `data:image/jpeg;base64,${Buffer.from('JPG').toString('base64')}`,
                    },
                  },
                ],
              },
            },
          ],
        }),
    });
    const r = await generate('image', {
      model: 'g/flash-image',
      prompt: 'dog',
      outDir: out,
      key: 'K',
      fetchFn: f,
    });
    expect(r.text).toBe('Here you go');
    expect(path.extname(r.files[0]!)).toBe('.jpg');
  });

  it('polls a video job until it completes, then downloads it', async () => {
    const out = await mkdtemp(path.join(tmpdir(), 'gen-'));
    let polls = 0;
    const f = fakeFetch({
      '/videos/v1/content': () => new Response('MP4', { headers: { 'content-type': 'video/mp4' } }),
      '/poll/v1': () => json({ status: ++polls < 2 ? 'in_progress' : 'completed' }),
      '/api/v1/videos': () => json({ id: 'v1', status: 'queued', polling_url: '/poll/v1' }),
    });
    const r = await genVideo({
      model: 'g/veo',
      prompt: 'waves',
      outDir: out,
      key: 'K',
      fetchFn: f,
      sleep: async () => {},
    });
    expect(polls).toBe(2);
    expect(await readFile(r.files[0]!, 'utf8')).toBe('MP4');
  });

  it("uses a speech model's own voice", async () => {
    const out = await mkdtemp(path.join(tmpdir(), 'gen-'));
    const calls: Call[] = [];
    const f = fakeFetch(
      {
        '/audio/speech/models': () =>
          json({
            data: [
              {
                id: 'm/tts',
                endpoints: [
                  {
                    output_modalities: [
                      {
                        supported_parameters: {
                          voice: { values: ['kore'] },
                          response_format: { values: ['mp3', 'pcm'] },
                        },
                      },
                    ],
                  },
                ],
              },
            ],
          }),
        '/audio/speech': () => new Response('MP3', { headers: { 'content-type': 'audio/mpeg' } }),
      },
      calls,
    );
    const r = await generate('audio', {
      model: 'm/tts',
      prompt: 'hello',
      outDir: out,
      key: 'K',
      fetchFn: f,
    });
    expect(path.extname(r.files[0]!)).toBe('.mp3');
    expect(JSON.parse(calls[1]!.init!.body as string)).toMatchObject({
      voice: 'kore',
      response_format: 'mp3',
      input: 'hello',
    });
  });

  it('reports OpenRouter errors without the key', async () => {
    const f = fakeFetch({
      '/images': () => json({ error: { message: 'Insufficient credits' } }, 402),
      '/chat/completions': () => json({ choices: [{ message: {} }] }),
    });
    await expect(
      generate('image', { model: 'm', prompt: 'x', outDir: tmpdir(), key: 'SECRET', fetchFn: f }),
    ).rejects.toThrow(/HTTP 402 \(Insufficient credits\)/);
  });
});
