/**
 * The room env: every value that travels from the host laptop into the room containers
 * (ADR 0021). One declaration, read by all four stations:
 *
 *   `junto up` writes ~/.junto/.env → docker/compose.yaml passes it on → container env → server config.ts
 *
 * `docker/test/room-env.test.ts` checks compose.yaml against this list and runs the whole chain in-process.
 * Paths inside the images (JUNTO_DATA_DIR, JUNTO_ASKPASS, …) are NOT room env: config.ts defaults them.
 */
export interface RoomEnvKey {
  /** The variable in ~/.junto/.env (and in the shell, for a hand-run `docker compose`). */
  readonly name: string;
  /** `junto up` rewrites it on every start/update; `operator` keys are only ever set by hand and are kept. */
  readonly setBy: 'junto up' | 'operator';
  /** Required keys must reach the app container non-empty, or the server refuses to start. */
  readonly required: boolean;
  /** Container variables compose derives from it, per service. */
  readonly app: readonly string[];
  readonly workspace: readonly string[];
  /** Compose settings (not env) that use it, as `<service>.<setting>`. */
  readonly settings: readonly string[];
  readonly doc: string;
}

export const ROOM_ENV = {
  hostname: {
    name: 'JUNTO_HOSTNAME',
    setBy: 'junto up',
    required: true,
    app: ['TS_HOSTNAME', 'JUNTO_WS_HOSTNAME'],
    workspace: ['TS_HOSTNAME'],
    settings: [],
    doc: 'Tailnet name of the app container; the workspace is <name>-ws.',
  },
  hostLogin: {
    name: 'JUNTO_HOST_LOGIN',
    setBy: 'junto up',
    required: true,
    app: ['JUNTO_HOST_LOGIN'],
    workspace: [],
    settings: [],
    doc: "The host's tailnet login (ADR 0018).",
  },
  githubClientId: {
    name: 'JUNTO_GITHUB_CLIENT_ID',
    setBy: 'operator',
    required: false,
    app: ['JUNTO_GITHUB_CLIENT_ID'],
    workspace: [],
    settings: [],
    doc: 'Overrides the built-in OAuth App client ID (ADR 0010). Self-hosters set their own.',
  },
  watchPoll: {
    name: 'JUNTO_WATCH_POLL',
    setBy: 'operator',
    required: false,
    app: ['JUNTO_WATCH_POLL'],
    workspace: [],
    settings: [],
    doc: '1 = chokidar polling instead of inotify (fallback from ADR 0003).',
  },
  wsMem: {
    name: 'JUNTO_WS_MEM',
    setBy: 'operator',
    required: false,
    app: [],
    workspace: [],
    settings: ['workspace.mem_limit'],
    doc: 'Workspace memory limit (default 6g).',
  },
  wsCpus: {
    name: 'JUNTO_WS_CPUS',
    setBy: 'operator',
    required: false,
    app: [],
    workspace: [],
    settings: ['workspace.cpus'],
    doc: 'Workspace CPU limit (default 3; must not exceed your CPU count).',
  },
} as const satisfies Record<string, RoomEnvKey>;

export const ROOM_ENV_KEYS: readonly RoomEnvKey[] = Object.values(ROOM_ENV);

/** App-container variables that come from a required key but are missing or empty in `env`. */
export function missingRoomEnv(env: Readonly<Record<string, string | undefined>>): string[] {
  return ROOM_ENV_KEYS.filter((k) => k.required)
    .flatMap((k) => k.app)
    .filter((v) => !env[v]);
}

type JuntoUpValues = {
  [
    K in keyof typeof ROOM_ENV as (typeof ROOM_ENV)[K]['setBy'] extends 'junto up' ? K : never
  ]: string;
};

/** Parses a .env file as `junto up` writes it: `KEY=value` lines, `#` comments, no quoting. */
export function parseRoomEnv(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (m) out.set(m[1]!, m[2]!.trim());
  }
  return out;
}

/**
 * The ~/.junto/.env text: the keys `junto up` owns, from `values`, then every other line of `existing`
 * kept as it was (operator keys, comments). Values must not contain newlines.
 */
export function renderRoomEnv(values: JuntoUpValues, existing = ''): string {
  const owned = ROOM_ENV_KEYS.filter((k) => k.setBy === 'junto up');
  const ownedNames = new Set(owned.map((k) => k.name));
  const lines: string[] = [];
  for (const [id, key] of Object.entries(ROOM_ENV)) {
    if (key.setBy !== 'junto up') continue;
    const v = values[id as keyof JuntoUpValues];
    if (!v || /[\r\n]/.test(v)) throw new Error(`${key.name} must be a non-empty single line`);
    lines.push(`${key.name}=${v}`);
  }
  const kept = existing
    .split('\n')
    .filter((l) => l.trim() !== '')
    .filter((l) => {
      const name = /^\s*([A-Za-z_][A-Za-z0-9_]*)=/.exec(l)?.[1];
      // Drops keys junto up owns (rewritten above) and JUNTO_VERSION, which nothing reads any more.
      return !name || (!ownedNames.has(name) && name !== 'JUNTO_VERSION');
    });
  return [...lines, ...kept, ''].join('\n');
}
