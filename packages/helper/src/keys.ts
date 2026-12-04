import { readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { KeyProvider, PROVIDER_KEY, type AgentAuth, type AgentProvider } from '@junto/shared';
import { juntoHome } from './config';

/**
 * ADR 0050 (Part A): API keys live on this laptop only, in ~/.junto/keys.json (owner-only, like
 * config.json). They reach a coding CLI as environment variables for its own turn, and are never sent to
 * the server, written into the workspace or put in a prompt.
 */
export type Keys = Partial<Record<KeyProvider, string>>;

/** The variables each key goes in (every CLI we run reads one of these). */
export const KEY_ENV: Record<KeyProvider, readonly string[]> = {
  anthropic: ['ANTHROPIC_API_KEY'],
  // `codex exec` reads CODEX_API_KEY; opencode and Hermes read OPENAI_API_KEY.
  openai: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  google: ['GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  deepseek: ['DEEPSEEK_API_KEY'],
};
export const KEY_LABELS: Record<KeyProvider, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google (Gemini)',
  openrouter: 'OpenRouter',
  deepseek: 'DeepSeek',
};

export const keysFile = () => path.join(juntoHome(), 'keys.json');

/** Read on every run, so `junto key set` works without restarting the helper. */
export function loadKeys(): Keys {
  try {
    const raw = JSON.parse(readFileSync(keysFile(), 'utf8')) as Record<string, unknown>;
    const out: Keys = {};
    for (const k of KeyProvider.options) {
      const v = raw[k];
      if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export async function saveKey(name: KeyProvider, value: string | null): Promise<void> {
  const keys = loadKeys();
  if (value) keys[name] = value.trim();
  else delete keys[name];
  await mkdir(juntoHome(), { recursive: true, mode: 0o700 });
  const tmp = `${keysFile()}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(keys, null, 2) + '\n', { mode: 0o600 });
  await rename(tmp, keysFile());
}

/** `sk-or-…abcd`: enough to tell keys apart, never the key. */
export function maskKey(v: string): string {
  return v.length <= 8 ? '…' : `${v.slice(0, Math.min(6, v.length - 4))}…${v.slice(-4)}`;
}

/** The keys an AI uses: one, all (opencode and Hermes pick by model) or none (Ollama). */
export function keysFor(provider: AgentProvider): readonly KeyProvider[] {
  const k = PROVIDER_KEY[provider];
  return k === 'none' ? [] : k === null ? KeyProvider.options : [k];
}

/** Is the key this AI needs saved (or already in the helper's environment)? Undefined = it needs none. */
export function keySet(
  provider: AgentProvider,
  keys: Keys = loadKeys(),
  base: NodeJS.ProcessEnv = process.env,
): boolean | undefined {
  const k = PROVIDER_KEY[provider];
  if (k === 'none') return undefined;
  const has = (p: KeyProvider) => !!keys[p] || KEY_ENV[p].some((v) => !!base[v]);
  return k === null ? KeyProvider.options.some(has) : has(k);
}

/**
 * The agent's environment for its auth choice. `subscription` drops every API key variable it could
 * read, so a key that happens to be set can't be billed instead of the sign-in; `apiKey` sets them from
 * keys.json (falling back to what's already set). Unset leaves the environment as it is.
 */
export function agentEnv(
  base: NodeJS.ProcessEnv,
  provider: AgentProvider,
  auth: AgentAuth | undefined,
  keys: Keys = loadKeys(),
): { env: NodeJS.ProcessEnv; problem?: string } {
  const env: NodeJS.ProcessEnv = { ...base };
  const relevant = keysFor(provider);
  if (auth === 'subscription') {
    for (const k of relevant) for (const v of KEY_ENV[k]) delete env[v];
    return { env };
  }
  for (const k of relevant) {
    const value = keys[k];
    if (value) for (const v of KEY_ENV[k]) env[v] = value;
  }
  if (auth === 'apiKey' && keySet(provider, keys, base) === false) {
    const k = PROVIDER_KEY[provider];
    const problem =
      typeof k === 'string' && k !== 'none'
        ? `No ${KEY_LABELS[k]} API key on this laptop: run \`junto key set ${k}\`.`
        : 'No API key on this laptop: run `junto key set <provider>`.';
    return { env, problem };
  }
  return { env };
}
