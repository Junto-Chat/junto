import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createOpenRouterModels, type AgentProvider, type OpenRouterKind } from '@junto/shared';
import { compareVersions } from '../claude/version';
import { keySet, KEY_LABELS } from '../keys';
import { createGeneratorParser, generatedFiles, generatorLaunch } from './generator';
import { MIN_OPENCODE_VERSION, opencodeConfig, opencodeProvider } from './opencode';
import type { AgentEvent, Launch, Parser, Provider, ProviderCheck, TurnOptions } from './types';

const run = promisify(execFile);

/**
 * ADR 0050: DeepSeek, OpenRouter and Ollama as AIs of their own. opencode runs them behind the scenes
 * (same permissions and guard plugin), with the model under its provider's prefix and the key from
 * `junto key set` in the provider's environment variable.
 */
async function opencodeVersion(command: string): Promise<ProviderCheck> {
  let version: string | null;
  try {
    const { stdout } = await run(command, ['--version'], { timeout: 15_000 });
    version = /(\d+\.\d+\.\d+)/.exec(stdout)?.[1] ?? null;
  } catch {
    return {
      ok: false,
      version: null,
      problem: `opencode runs this AI and isn't installed (or not at ${command}): see opencode.ai.`,
    };
  }
  if (!version || compareVersions(version, MIN_OPENCODE_VERSION) < 0)
    return {
      ok: false,
      version,
      problem: `opencode ${version ?? '?'} is too old: update to ${MIN_OPENCODE_VERSION} or later (opencode upgrade).`,
    };
  return { ok: true, version };
}

export const prefixed = (prefix: string, model: string) =>
  model.startsWith(`${prefix}/`) ? model : `${prefix}/${model}`;

function viaLaunch(o: TurnOptions, prefix: string, model: string): Launch {
  // Each provider's sign-in is its key: no `effort` variants (they're opencode's per-provider presets).
  return opencodeProvider.launch({ ...o, model: prefixed(prefix, model), effort: undefined });
}

function keyCheck(id: AgentProvider, base: ProviderCheck): ProviderCheck {
  const has = keySet(id) ?? true;
  const label = id === 'deepseek' ? KEY_LABELS.deepseek : KEY_LABELS.openrouter;
  if (has) return { ...base };
  return {
    ...base,
    ok: false,
    problem: `No ${label} API key on this laptop: run \`junto key set ${id}\`.`,
  };
}

export const deepseekProvider: Provider = {
  ...opencodeProvider,
  id: 'deepseek',
  label: 'DeepSeek',
  commandId: 'opencode',
  launch: (o) => viaLaunch(o, 'deepseek', o.model ?? 'deepseek-chat'),
  check: async (command) => keyCheck('deepseek', await opencodeVersion(command)),
};

/** What an OpenRouter model does, from its live lists (cached by the helper for an hour). */
const openRouterModels = createOpenRouterModels();
export async function openRouterKind(model: string): Promise<OpenRouterKind> {
  try {
    return (await openRouterModels.get()).find((m) => m.id === model)?.kind ?? 'agent';
  } catch {
    // Offline lists: assume a tool-using text model (opencode reports a clear error if it isn't).
    return 'agent';
  }
}

/** opencode's lines or the generator's (marked `gen: true`), whichever this run turns out to print. */
export function createOpenRouterParser(): Parser {
  const oc = opencodeProvider.createParser();
  const gen = createGeneratorParser();
  let isGen = false;
  return {
    line(l) {
      if (/^\{"gen":true/.test(l)) {
        isGen = true;
        return gen.line(l);
      }
      return isGen ? [] : oc.line(l);
    },
    end: () => (isGen ? gen.end() : oc.end()),
  };
}

/**
 * Text models that use tools work in the workspace through opencode; image, video and audio models (and
 * chat models without tools) are generator AIs (ADR 0050).
 */
export const openrouterProvider: Provider = {
  ...opencodeProvider,
  id: 'openrouter',
  label: 'OpenRouter',
  commandId: 'opencode',
  launch: (o) => viaLaunch(o, 'openrouter', o.model ?? ''),
  async launchAsync(o) {
    const model = o.model ?? '';
    const kind = await openRouterKind(model);
    return kind === 'agent' ? viaLaunch(o, 'openrouter', model) : generatorLaunch(o, kind, model);
  },
  createParser: createOpenRouterParser,
  madeFiles: generatedFiles,
  async check(command) {
    const c = await opencodeVersion(command);
    // Generators don't need opencode: only text models that work in the workspace do.
    const base: ProviderCheck = c.ok
      ? c
      : {
          ok: true,
          version: c.version,
          problem: `${c.problem} Until then, only image, video and audio models work.`,
        };
    return keyCheck('openrouter', base);
  },
};

/** Where Ollama listens (OLLAMA_HOST, as its own CLI reads it). */
export function ollamaBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const h = env.OLLAMA_HOST?.trim();
  if (!h) return 'http://127.0.0.1:11434';
  const withScheme = /^https?:\/\//.test(h) ? h : `http://${h}`;
  return withScheme.replace(/\/+$/, '');
}

/** opencode has no built-in Ollama provider: declare one (OpenAI-compatible) with the chosen model. */
export function ollamaConfig(alias: string, model: string, env = process.env): string {
  const config = JSON.parse(opencodeConfig(alias)) as Record<string, unknown>;
  config.provider = {
    ollama: {
      npm: '@ai-sdk/openai-compatible',
      name: 'Ollama',
      options: { baseURL: `${ollamaBaseUrl(env)}/v1` },
      models: { [model]: { name: model, tools: true } },
    },
  };
  return JSON.stringify(config, null, 2);
}

/** `ollama list`: NAME is the first column after the header. */
export function parseOllamaList(stdout: string): string[] {
  return stdout
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/)[0] ?? '')
    .filter((n) => /^[a-z0-9][a-z0-9._/:-]*$/i.test(n))
    .slice(0, 200);
}

export const ollamaProvider: Provider = {
  ...opencodeProvider,
  id: 'ollama',
  label: 'Ollama',
  commandId: 'opencode',
  launch(o) {
    const model = (o.model ?? '').replace(/^ollama\//, '');
    const l = viaLaunch(o, 'ollama', model);
    return { ...l, files: { ...l.files, 'opencode.json': ollamaConfig(o.alias, model) } };
  },
  async check(command) {
    const c = await opencodeVersion(command);
    let models: string[];
    try {
      const { stdout } = await run('ollama', ['list'], { timeout: 15_000 });
      models = parseOllamaList(stdout);
    } catch {
      return {
        ...c,
        ok: false,
        problem:
          "Ollama isn't installed or isn't running: see ollama.com, then `ollama pull <model>`.",
      };
    }
    if (models.length === 0)
      return {
        ...c,
        ok: false,
        models,
        problem: 'Ollama has no models yet: run `ollama pull <model>`.',
      };
    return { ...c, models };
  },
};

export type { AgentEvent };
