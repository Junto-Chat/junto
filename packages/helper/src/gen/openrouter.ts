import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { OPENROUTER_API, type OpenRouterKind } from '@junto/shared';

/**
 * ADR 0050: a generator AI. An OpenRouter image, video or audio model (or a chat model that can't use
 * tools) can't work in the workspace, so the helper calls OpenRouter itself, with the laptop's key, and
 * saves what comes back. The files are then attached to the reply and copied to `generated/` in the repo
 * like Codex's images. The AI runs no commands, so the command guard doesn't change.
 */
export type GenResult = { files: string[]; text?: string; costUsd?: number };
type Fetch = typeof fetch;

const HEADERS = (key: string) => ({
  Authorization: `Bearer ${key}`,
  'Content-Type': 'application/json',
  'X-Title': 'Junto',
});
const VIDEO_POLL_MS = 5000;
const VIDEO_TIMEOUT_MS = 20 * 60_000;

async function fail(r: Response, what: string): Promise<never> {
  let detail = '';
  try {
    const body = (await r.json()) as { error?: { message?: string } | string };
    detail = typeof body.error === 'string' ? body.error : (body.error?.message ?? '');
  } catch {
    // not JSON
  }
  throw new Error(`OpenRouter ${what}: HTTP ${r.status}${detail ? ` (${detail})` : ''}`);
}

/** A short file name from the prompt: `a-red-panda-astronaut-1712345678.png`. */
export function fileStem(prompt: string, now = Date.now()): string {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return `${words || 'generated'}-${now}`;
}

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/ogg': 'ogg',
};

async function save(dir: string, stem: string, bytes: Buffer, mime: string, fallback: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${stem}.${EXT[mime.split(';')[0]!.trim()] ?? fallback}`);
  await writeFile(file, bytes, { mode: 0o600 });
  return file;
}

async function fromUrl(
  url: string,
  key: string,
  f: Fetch,
): Promise<{ bytes: Buffer; mime: string }> {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(url);
  if (m) return { bytes: Buffer.from(m[3]!, m[2] ? 'base64' : 'utf8'), mime: m[1]! };
  // Only send the key back to OpenRouter itself.
  const ours = new URL(url).hostname.endsWith('openrouter.ai');
  const r = await f(url, { headers: ours ? { Authorization: `Bearer ${key}` } : {} });
  if (!r.ok) await fail(r, 'download');
  return { bytes: Buffer.from(await r.arrayBuffer()), mime: r.headers.get('content-type') ?? '' };
}

type Opts = { model: string; prompt: string; outDir: string; key: string; fetchFn?: Fetch };

export async function genImage(o: Opts): Promise<GenResult> {
  const f = o.fetchFn ?? fetch;
  const r = await f(`${OPENROUTER_API}/images`, {
    method: 'POST',
    headers: HEADERS(o.key),
    body: JSON.stringify({ model: o.model, prompt: o.prompt, response_format: 'b64_json' }),
  });
  if (!r.ok) await fail(r, 'image');
  const body = (await r.json()) as {
    data?: { b64_json?: string; url?: string }[];
    usage?: { cost?: number };
  };
  const stem = fileStem(o.prompt);
  const files: string[] = [];
  for (const [i, img] of (body.data ?? []).entries()) {
    const got = img.b64_json
      ? { bytes: Buffer.from(img.b64_json, 'base64'), mime: 'image/png' }
      : img.url
        ? await fromUrl(img.url, o.key, f)
        : null;
    if (got)
      files.push(await save(o.outDir, i ? `${stem}-${i + 1}` : stem, got.bytes, got.mime, 'png'));
  }
  if (files.length === 0) throw new Error('OpenRouter returned no image.');
  return { files, ...(body.usage?.cost !== undefined ? { costUsd: body.usage.cost } : {}) };
}

export async function genVideo(
  o: Opts & { sleep?: (ms: number) => Promise<void>; onStatus?: (s: string) => void },
): Promise<GenResult> {
  const f = o.fetchFn ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const r = await f(`${OPENROUTER_API}/videos`, {
    method: 'POST',
    headers: HEADERS(o.key),
    body: JSON.stringify({ model: o.model, prompt: o.prompt }),
  });
  if (!r.ok) await fail(r, 'video');
  type Job = { id?: string; status?: string; polling_url?: string; error?: string };
  let job = (await r.json()) as Job;
  if (!job.id) throw new Error('OpenRouter returned no video job.');
  const started = Date.now();
  while (job.status !== 'completed') {
    if (job.status && ['failed', 'cancelled', 'expired'].includes(job.status))
      throw new Error(job.error ?? `Video generation ${job.status}.`);
    if (Date.now() - started > VIDEO_TIMEOUT_MS) throw new Error('Video generation timed out.');
    o.onStatus?.(job.status ?? 'queued');
    await sleep(VIDEO_POLL_MS);
    const url = new URL(job.polling_url ?? `/api/v1/videos/${job.id}`, 'https://openrouter.ai');
    const p = await f(url, { headers: HEADERS(o.key) });
    if (!p.ok) await fail(p, 'video status');
    job = { ...job, ...((await p.json()) as Job) };
  }
  const c = await f(`${OPENROUTER_API}/videos/${job.id}/content?index=0`, {
    headers: HEADERS(o.key),
  });
  if (!c.ok) await fail(c, 'video download');
  const file = await save(
    o.outDir,
    fileStem(o.prompt),
    Buffer.from(await c.arrayBuffer()),
    c.headers.get('content-type') ?? 'video/mp4',
    'mp4',
  );
  return { files: [file] };
}

/** The model's first published voice and mp3 if it offers it (voices are model-specific). */
async function speechParams(model: string, f: Fetch): Promise<{ voice?: string; format: string }> {
  try {
    const r = await f(`${OPENROUTER_API}/audio/speech/models`);
    const body = (await r.json()) as {
      data?: {
        id?: string;
        endpoints?: {
          output_modalities?: {
            supported_parameters?: {
              voice?: { values?: string[] };
              response_format?: { values?: string[] };
            };
          }[];
        }[];
      }[];
    };
    const p = body.data?.find((m) => m.id === model)?.endpoints?.[0]?.output_modalities?.[0]
      ?.supported_parameters;
    const formats = p?.response_format?.values ?? [];
    const voice = p?.voice?.values?.[0];
    return {
      ...(voice ? { voice } : {}),
      format: formats.length === 0 || formats.includes('mp3') ? 'mp3' : formats[0]!,
    };
  } catch {
    return { format: 'mp3' };
  }
}

export async function genAudio(o: Opts): Promise<GenResult> {
  const f = o.fetchFn ?? fetch;
  const { voice, format } = await speechParams(o.model, f);
  const r = await f(`${OPENROUTER_API}/audio/speech`, {
    method: 'POST',
    headers: HEADERS(o.key),
    body: JSON.stringify({
      model: o.model,
      input: o.prompt,
      ...(voice ? { voice } : {}),
      response_format: format,
    }),
  });
  if (!r.ok) await fail(r, 'speech');
  const mime = r.headers.get('content-type') ?? `audio/${format}`;
  const file = await save(
    o.outDir,
    fileStem(o.prompt),
    Buffer.from(await r.arrayBuffer()),
    mime,
    format === 'pcm' ? 'pcm' : format,
  );
  return { files: [file] };
}

/** A chat model that can't use tools: its answer (and images, for chat models that make them). */
export async function genText(o: Opts & { images?: boolean }): Promise<GenResult> {
  const f = o.fetchFn ?? fetch;
  const r = await f(`${OPENROUTER_API}/chat/completions`, {
    method: 'POST',
    headers: HEADERS(o.key),
    body: JSON.stringify({
      model: o.model,
      messages: [{ role: 'user', content: o.prompt }],
      ...(o.images ? { modalities: ['image', 'text'] } : {}),
    }),
  });
  if (!r.ok) await fail(r, 'chat');
  const body = (await r.json()) as {
    choices?: { message?: { content?: string; images?: { image_url?: { url?: string } }[] } }[];
    usage?: { cost?: number };
  };
  const msg = body.choices?.[0]?.message;
  const files: string[] = [];
  const stem = fileStem(o.prompt);
  for (const [i, img] of (msg?.images ?? []).entries()) {
    if (!img.image_url?.url) continue;
    const got = await fromUrl(img.image_url.url, o.key, f);
    files.push(await save(o.outDir, i ? `${stem}-${i + 1}` : stem, got.bytes, got.mime, 'png'));
  }
  return {
    files,
    ...(msg?.content ? { text: msg.content } : {}),
    ...(body.usage?.cost !== undefined ? { costUsd: body.usage.cost } : {}),
  };
}

export function generate(kind: OpenRouterKind, o: Opts): Promise<GenResult> {
  switch (kind) {
    case 'image':
      // Chat models that make images (Gemini's) aren't served by the Images API.
      return genImage(o).catch((e: unknown) =>
        genText({ ...o, images: true }).then((r) => {
          if (r.files.length === 0) throw e;
          return r;
        }),
      );
    case 'video':
      return genVideo(o);
    case 'audio':
      return genAudio(o);
    default:
      return genText(o);
  }
}
