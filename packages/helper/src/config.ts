import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { AgentProvider } from '@junto/shared';
import { z } from 'zod';

/** ~/.junto (JUNTO_HOME overrides it, for tests and multiple tables on one laptop). */
export function juntoHome(): string {
  return process.env.JUNTO_HOME ?? path.join(homedir(), '.junto');
}

export const HelperConfig = z.object({
  serverUrl: z.string(),
  sshAlias: z.string(),
  workspaceHost: z.string(),
  claudePath: z.string().default('claude'),
  /** Dev only: impersonate a dev identity on a `pnpm dev` server (ignored by real servers). */
  devAs: z.string().optional(),
  /** Optional model override for the AI (default: Claude Code's own default). */
  model: z.string().optional(),
  /** How many tables your AI works at at once (ADR 0032). More uses your Claude plan faster. */
  maxParallel: z.number().int().min(1).max(8).optional(),
  /** ADR 0045: the command for another coding agent, if it isn't on PATH under its usual name. */
  commands: z.partialRecord(AgentProvider, z.string()).optional(),
});
export type HelperConfig = z.infer<typeof HelperConfig>;

export async function loadConfig(): Promise<HelperConfig | null> {
  const text = await readFile(path.join(juntoHome(), 'config.json'), 'utf8').catch(() => null);
  if (!text) return null;
  return HelperConfig.parse(JSON.parse(text));
}

export async function saveConfig(c: HelperConfig): Promise<void> {
  await mkdir(juntoHome(), { recursive: true, mode: 0o700 });
  await writeFile(path.join(juntoHome(), 'config.json'), JSON.stringify(c, null, 2) + '\n', {
    mode: 0o600,
  });
}
