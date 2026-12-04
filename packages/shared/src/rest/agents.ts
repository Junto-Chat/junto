import { z } from 'zod';
import { AiAvatar } from '../ai-avatars';
import { Ulid } from '../ids';
import { AI_CHARACTER_MAX } from './me';

/**
 * ADR 0045: the coding agent behind an AI. Claude Code is the only one in Phase 1a; the others arrive as
 * helper adapters (beta until someone confirms them on a laptop).
 */
export const AgentProvider = z.enum([
  'claude',
  'codex',
  'gemini',
  'opencode',
  'deepseek',
  'openrouter',
  'ollama',
  'hermes',
]);
export type AgentProvider = z.infer<typeof AgentProvider>;
/** The providers the helper can run today. */
export const AVAILABLE_PROVIDERS: readonly AgentProvider[] = [
  'claude',
  'gemini',
  'opencode',
  'codex',
  'deepseek',
  'openrouter',
  'ollama',
  'hermes',
];
/** Available, but not yet confirmed on a real laptop (ADR 0045). */
export const BETA_PROVIDERS: readonly AgentProvider[] = [
  'gemini',
  'opencode',
  'codex',
  'deepseek',
  'openrouter',
  'ollama',
  'hermes',
];
export const PROVIDER_LABELS: Record<AgentProvider, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  opencode: 'opencode',
  deepseek: 'DeepSeek',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
  hermes: 'Hermes Agent',
};

/**
 * ADR 0050: where an AI's model access comes from. `subscription` = the coding CLI's own sign-in (and no
 * API key from the laptop's environment, so it can't be billed by accident); `apiKey` = the key saved
 * with `junto key set`. Unset = leave the environment as it is (how AIs ran before keys).
 */
export const AgentAuth = z.enum(['subscription', 'apiKey']);
export type AgentAuth = z.infer<typeof AgentAuth>;
/** The API keys `junto key set <name>` stores on the laptop (never sent to the server). */
export const KeyProvider = z.enum(['anthropic', 'openai', 'google', 'openrouter', 'deepseek']);
export type KeyProvider = z.infer<typeof KeyProvider>;
/**
 * The key each AI uses in API-key mode: null = several (opencode and Hermes get every saved key and
 * pick by model), 'none' = no key at all (Ollama runs models locally).
 */
export const PROVIDER_KEY: Record<AgentProvider, KeyProvider | null | 'none'> = {
  claude: 'anthropic',
  codex: 'openai',
  gemini: 'google',
  opencode: null,
  deepseek: 'deepseek',
  openrouter: 'openrouter',
  ollama: 'none',
  hermes: null,
};
/** AIs that only work with an API key (no subscription sign-in exists for them). */
export const KEY_ONLY_PROVIDERS: readonly AgentProvider[] = ['deepseek', 'openrouter'];
/** AIs that need a model chosen (there's no sensible default). */
export const MODEL_REQUIRED_PROVIDERS: readonly AgentProvider[] = ['openrouter', 'ollama'];

/**
 * An OpenRouter model, by what it does in Junto: `agent` = a text model that can use tools (works in the
 * workspace through opencode); `text` = chat only; `image` / `video` / `audio` = a generator AI that
 * makes a file from the prompt (ADR 0050).
 */
export const OpenRouterKind = z.enum(['agent', 'text', 'image', 'video', 'audio']);
export type OpenRouterKind = z.infer<typeof OpenRouterKind>;
export const OpenRouterModel = z.object({
  id: z.string(),
  name: z.string(),
  kind: OpenRouterKind,
});
export type OpenRouterModel = z.infer<typeof OpenRouterModel>;
/** GET /api/models/openrouter: OpenRouter's live model list (cached by the server). */
export const OpenRouterModelList = z.object({ models: z.array(OpenRouterModel) });
/** How many agents one person may have. */
export const MAX_AGENTS = 5;

export const AgentName = z.string().trim().min(1).max(100);
export const AgentModel = z
  .string()
  .trim()
  .max(160)
  .regex(/^[a-z0-9][a-z0-9._/:[\]@+-]*$/i);
export const AgentEffort = z.enum(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
export type AgentEffort = z.infer<typeof AgentEffort>;

const STANDARD = ['low', 'medium', 'high'] as const;
const CODEX_EFFORT = [...STANDARD, 'xhigh', 'max', 'ultra'] as const;
const CLAUDE_EFFORT = [...STANDARD, 'xhigh', 'max'] as const;

type ModelOption = { id: string; label: string; efforts: readonly AgentEffort[] };

export const AGENT_MODELS: Record<AgentProvider, readonly ModelOption[]> = {
  claude: [
    { id: 'sonnet', label: 'Sonnet', efforts: CLAUDE_EFFORT },
    { id: 'opus', label: 'Opus', efforts: CLAUDE_EFFORT },
    { id: 'haiku', label: 'Haiku', efforts: STANDARD },
    { id: 'fable', label: 'Fable', efforts: CLAUDE_EFFORT },
  ],
  codex: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: CODEX_EFFORT },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', efforts: CODEX_EFFORT },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', efforts: CODEX_EFFORT },
  ],
  gemini: [
    { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview', efforts: STANDARD },
    {
      id: 'gemini-3-flash-preview',
      label: 'Gemini 3 Flash Preview',
      efforts: ['minimal', ...STANDARD],
    },
    { id: 'gemini-3-pro-preview', label: 'Gemini 3 Pro Preview', efforts: ['low', 'high'] },
  ],
  opencode: [
    {
      id: 'anthropic/claude-sonnet-5-5',
      label: 'Anthropic · Claude Sonnet 5.5',
      efforts: CLAUDE_EFFORT,
    },
    {
      id: 'anthropic/claude-opus-5-5',
      label: 'Anthropic · Claude Opus 5.5',
      efforts: CLAUDE_EFFORT,
    },
    {
      id: 'google/gemini-3.1-pro-preview',
      label: 'Google · Gemini 3.1 Pro Preview',
      efforts: STANDARD,
    },
  ],
  deepseek: [
    { id: 'deepseek-chat', label: 'DeepSeek Chat', efforts: [] },
    { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner', efforts: [] },
  ],
  // Live lists: OpenRouter's from GET /api/models/openrouter, Ollama's from the helper (`ollama list`).
  openrouter: [],
  ollama: [],
  hermes: [
    { id: 'anthropic/claude-sonnet-5-5', label: 'Claude Sonnet 5.5', efforts: [] },
    { id: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: [] },
  ],
};

export function agentEfforts(
  provider: AgentProvider,
  model: string | null,
): readonly AgentEffort[] {
  if (!model) return [];
  const preset = AGENT_MODELS[provider].find((item) => item.id === model);
  if (preset) return preset.efforts;
  switch (provider) {
    case 'claude':
      return CLAUDE_EFFORT;
    case 'codex':
      return CODEX_EFFORT;
    case 'opencode':
      return ['minimal', ...STANDARD, 'xhigh', 'max'];
    case 'gemini':
    case 'deepseek':
    case 'openrouter':
    case 'ollama':
    case 'hermes':
      return [];
  }
}

/** One AI agent. Its first agent's id is its owner's user id (ADR 0045). */
export const Agent = z.object({
  id: Ulid,
  ownerId: Ulid,
  name: z.string(),
  avatar: AiAvatar.nullable(),
  provider: AgentProvider,
});
export type Agent = z.infer<typeof Agent>;

/** GET /api/agents: everyone's agents (not archived). */
export const AgentList = z.object({ agents: z.array(Agent) });

/** Your own agent, including its private configuration. */
export const MyAgent = Agent.extend({
  character: z.string(),
  model: AgentModel.nullable().default(null),
  effort: AgentEffort.nullable().default(null),
  auth: AgentAuth.nullable().default(null),
});
export type MyAgent = z.infer<typeof MyAgent>;
/** A coding agent on your laptop, as your helper last reported it (ADR 0045). */
export const ProviderStatus = z.object({
  id: AgentProvider,
  ok: z.boolean(),
  version: z.string().max(64).nullable(),
  problem: z.string().max(500).optional(),
  /** ADR 0050: whether the API key this AI needs is saved on the laptop (absent = no key needed). */
  keySet: z.boolean().optional(),
  /** Models installed locally (Ollama's `ollama list`). */
  models: z.array(z.string().max(160)).max(200).optional(),
});
export type ProviderStatus = z.infer<typeof ProviderStatus>;

/** GET /api/me/agents, with the coding agents your helper can run (empty while it's offline). */
export const MyAgentList = z.object({
  agents: z.array(MyAgent),
  providers: z.array(ProviderStatus).optional(),
});

/** POST /api/me/agents */
export const CreateAgent = z.object({
  name: AgentName,
  avatar: AiAvatar.nullable().optional(),
  provider: AgentProvider,
  character: z.string().trim().max(AI_CHARACTER_MAX).optional(),
  model: AgentModel.nullable().optional(),
  effort: AgentEffort.nullable().optional(),
  auth: AgentAuth.nullable().optional(),
});
export type CreateAgent = z.infer<typeof CreateAgent>;

/** PATCH /api/me/agents/:agentId */
export const UpdateAgent = CreateAgent.partial();
export type UpdateAgent = z.infer<typeof UpdateAgent>;
export const AgentParams = z.object({ agentId: Ulid });

/** PUT /api/tables/:id/main-agent: which of your agents answers untagged messages and whispers here. */
export const SetMainAgent = z.object({ agentId: Ulid });
