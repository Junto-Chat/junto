import { z } from 'zod';

/**
 * The founders' "Junto" OAuth App (ADR 0010), device flow on. A client ID is public; there is no secret.
 * Self-hosters override it with JUNTO_GITHUB_CLIENT_ID (room env, ADR 0021).
 */
export const DEFAULT_GITHUB_CLIENT_ID = 'Ov23lidGRINL3PglYXv1';

const ConfigSchema = z.object({
  /** Always 127.0.0.1 (SPEC §3.1 A1). Not configurable on purpose. */
  host: z.literal('127.0.0.1'),
  port: z.coerce.number().int().min(1).max(65535),
  dataDir: z.string().min(1),
  workspaceDir: z.string().min(1),
  /** Built web UI. Missing folder = no static serving (dev uses Vite). */
  publicDir: z.string().min(1),
  /** The host's tailnet login (ADR 0018). Empty = nobody is host. */
  hostLogin: z.string(),
  /** OAuth App client ID for device flow (ADR 0010). Public; no secret anywhere. Empty = not set up. */
  githubClientId: z.string(),
  /** GIT_ASKPASS helper for network git (ADR 0009). */
  askpassPath: z.string().min(1),
  /** install.sh template (served at /install.sh) and the folder with the junto binaries (ADR 0017). */
  installScriptPath: z.string(),
  downloadsDir: z.string(),
  /** The workspace node's tailnet name, e.g. junto-john-ws (compose sets it). */
  wsHostname: z.string(),
  /** chokidar polling instead of inotify (fallback from ADR 0003). */
  watchPoll: z.boolean(),
  logLevel: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']),
});
export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return ConfigSchema.parse({
    host: '127.0.0.1',
    port: env.JUNTO_PORT ?? 3000,
    dataDir: env.JUNTO_DATA_DIR ?? '/data',
    workspaceDir: env.JUNTO_WORKSPACE_DIR ?? '/workspace',
    publicDir: env.JUNTO_PUBLIC_DIR ?? '/app/public',
    hostLogin: env.JUNTO_HOST_LOGIN ?? '',
    watchPoll: env.JUNTO_WATCH_POLL === '1',
    wsHostname: env.JUNTO_WS_HOSTNAME ?? '',
    installScriptPath: env.JUNTO_INSTALL_SCRIPT ?? '/app/install.sh',
    downloadsDir: env.JUNTO_DOWNLOADS_DIR ?? '/app/downloads',
    // `||`, not `??`: compose passes an unset key as an empty string (ADR 0021).
    githubClientId: env.JUNTO_GITHUB_CLIENT_ID || DEFAULT_GITHUB_CLIENT_ID,
    askpassPath: env.JUNTO_ASKPASS ?? '/app/git/askpass.sh',
    logLevel: env.JUNTO_LOG_LEVEL ?? 'info',
  });
}
