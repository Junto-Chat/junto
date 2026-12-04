import type { OpenRouterKind, OpenRouterModel } from './rest/agents';

/** ADR 0050: OpenRouter's public model lists, sorted into what each model does in Junto. */
export const OPENROUTER_API = 'https://openrouter.ai/api/v1';

export type OpenRouterRaw = {
  id?: unknown;
  name?: unknown;
  architecture?: { output_modalities?: unknown };
  supported_parameters?: unknown;
};
export type OpenRouterLists = {
  chat: OpenRouterRaw[];
  images: OpenRouterRaw[];
  videos: OpenRouterRaw[];
  speech: OpenRouterRaw[];
};

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 160;

/** One entry per model id; the dedicated media APIs win over the chat list. */
export function classifyOpenRouter(lists: OpenRouterLists): OpenRouterModel[] {
  const out = new Map<string, OpenRouterModel>();
  const add = (r: OpenRouterRaw, kind: OpenRouterKind) => {
    if (!str(r.id) || out.has(r.id)) return;
    out.set(r.id, { id: r.id, name: str(r.name) ? r.name : r.id, kind });
  };
  for (const r of lists.images) add(r, 'image');
  for (const r of lists.videos) add(r, 'video');
  for (const r of lists.speech) add(r, 'audio');
  for (const r of lists.chat) {
    const outputs = Array.isArray(r.architecture?.output_modalities)
      ? (r.architecture.output_modalities as unknown[])
      : ['text'];
    const params = Array.isArray(r.supported_parameters) ? r.supported_parameters : [];
    const kind: OpenRouterKind = outputs.includes('image')
      ? 'image'
      : outputs.includes('audio')
        ? 'audio'
        : params.includes('tools')
          ? 'agent'
          : 'text';
    add(r, kind);
  }
  return [...out.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** The lists, fetched and cached for an hour (the app for the model picker, the helper for each run). */
const TTL_MS = 60 * 60 * 1000;

export function createOpenRouterModels(
  fetchFn: typeof fetch = fetch,
  now: () => number = Date.now,
) {
  let cache: { at: number; models: OpenRouterModel[] } | null = null;
  const list = async (p: string): Promise<OpenRouterRaw[]> => {
    const r = await fetchFn(`${OPENROUTER_API}${p}`, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`OpenRouter ${p}: HTTP ${r.status}`);
    const body = (await r.json()) as { data?: unknown };
    return Array.isArray(body.data) ? (body.data as OpenRouterRaw[]) : [];
  };
  return {
    async get(): Promise<OpenRouterModel[]> {
      if (cache && now() - cache.at < TTL_MS) return cache.models;
      const [chat, images, videos, speech] = await Promise.all([
        list('/models'),
        list('/images/models').catch(() => []),
        list('/videos/models').catch(() => []),
        list('/audio/speech/models').catch(() => []),
      ]);
      cache = { at: now(), models: classifyOpenRouter({ chat, images, videos, speech }) };
      return cache.models;
    },
  };
}
