import { makeEvent, type PresenceEntry, type ServerToWeb } from '@junto/shared';
import type { Services } from '../services';

/** Presence for every known user, with their helper and AI status (SPEC F2). */
export function presenceEvent(svc: Services): ServerToWeb {
  const online = svc.hub.onlineUserIds();
  const list: PresenceEntry[] = svc.users.list().map((u) => ({
    userId: u.id,
    online: online.has(u.id),
    helperConnected: svc.hub.hasHelper(u.id),
    aiStatus: svc.ai ? svc.ai.aiStatus(u.id) : 'offline',
    aiTableId: svc.runs.runningFor(u.id)?.table_id ?? null,
    aiTableIds: svc.runs.runningAll(u.id).map((r) => r.table_id),
  }));
  return makeEvent('presence.updated', { users: list });
}
