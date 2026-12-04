import type { AgentProvider } from '@junto/shared';
import { claudeProvider } from './claude';
import { codexProvider } from './codex';
import { geminiProvider } from './gemini';
import { hermesProvider } from './hermes';
import { opencodeProvider } from './opencode';
import type { Provider } from './types';
import { deepseekProvider, ollamaProvider, openrouterProvider } from './via-opencode';

/** The coding agents this helper can run (ADR 0045). Others fail the turn with a clear message. */
export const PROVIDERS: Partial<Record<AgentProvider, Provider>> = {
  claude: claudeProvider,
  gemini: geminiProvider,
  opencode: opencodeProvider,
  codex: codexProvider,
  deepseek: deepseekProvider,
  openrouter: openrouterProvider,
  ollama: ollamaProvider,
  hermes: hermesProvider,
};

export function providerFor(id: AgentProvider | undefined): Provider | undefined {
  return PROVIDERS[id ?? 'claude'];
}

export type { Provider } from './types';
