import type { Services } from './services';

/**
 * The Room: the whole room server (people, machine, shared workspace), which holds the Tables
 * (ADR 0027). Its name is a host setting; until set, it comes from the hostname.
 */
export const ROOM_NAME_KEY = 'room_name';

/** `junto-pendoo-ws` → "Pendoo"; `junto-dev-ws` → "Dev"; nothing usable → "Junto". */
export function defaultRoomName(wsHostname: string): string {
  const base = wsHostname
    .replace(/-ws$/, '')
    .replace(/^junto(-|$)/, '')
    .trim();
  if (!base) return 'Junto';
  return base
    .split('-')
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ');
}

export const roomName = (svc: Services): string =>
  svc.settings.get<string | null>(ROOM_NAME_KEY, null) ?? defaultRoomName(svc.config.wsHostname);
