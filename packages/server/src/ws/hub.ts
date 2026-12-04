import type { ServerToHelper, ServerToWeb } from '@junto/shared';
import type { WebSocket } from 'ws';

type Tracked = WebSocket & { junto?: { alive: boolean; userId: string } };

/**
 * Keeps track of connected browser tabs per user and fans events out to them.
 * Helpers (M6) get their own map here.
 *
 * Reconnect strategy (SPEC §8.2 allows "replay or refetch"): REFETCH. On reconnect the client
 * reloads the table list and the newest page of the open table, so nothing is missed and the
 * server keeps no event log.
 */
export class Hub {
  private readonly web = new Map<string, Set<Tracked>>();
  /** One helper per user (SPEC §3.1 C). */
  private readonly helpers = new Map<string, Tracked>();
  private keepalive: NodeJS.Timeout | undefined;

  /** Returns true if this is the user's first open tab. */
  addWeb(userId: string, socket: WebSocket): boolean {
    const s = socket as Tracked;
    s.junto = { alive: true, userId };
    s.on('pong', () => {
      if (s.junto) s.junto.alive = true;
    });
    let set = this.web.get(userId);
    const first = !set || set.size === 0;
    if (!set) this.web.set(userId, (set = new Set()));
    set.add(s);
    return first;
  }

  /** Returns true if that was the user's last open tab. */
  removeWeb(userId: string, socket: WebSocket): boolean {
    const set = this.web.get(userId);
    if (!set) return false;
    set.delete(socket);
    if (set.size > 0) return false;
    this.web.delete(userId);
    return true;
  }

  /** Register a helper; returns the previous socket for this user, if any (the caller closes it). */
  setHelper(userId: string, socket: WebSocket): WebSocket | undefined {
    const s = socket as Tracked;
    s.junto = { alive: true, userId };
    s.on('pong', () => {
      if (s.junto) s.junto.alive = true;
    });
    const prev = this.helpers.get(userId);
    this.helpers.set(userId, s);
    return prev;
  }

  /** Returns true if this socket was the user's current helper. */
  removeHelper(userId: string, socket: WebSocket): boolean {
    if (this.helpers.get(userId) !== socket) return false;
    this.helpers.delete(userId);
    return true;
  }

  /** Close a helper whose heartbeats stopped (its close handler does the bookkeeping). */
  dropHelper(userId: string): void {
    this.helpers.get(userId)?.terminate();
  }

  hasHelper(userId: string): boolean {
    return this.helpers.has(userId);
  }

  sendToHelper(userId: string, event: ServerToHelper): boolean {
    const s = this.helpers.get(userId);
    if (!s || s.readyState !== s.OPEN) return false;
    s.send(JSON.stringify(event));
    return true;
  }

  onlineUserIds(): Set<string> {
    return new Set(this.web.keys());
  }

  broadcast(event: ServerToWeb, opts: { exceptUserId?: string } = {}): void {
    // Whispers (ADR 0034) go only to the person they're private to, whatever the caller asked. This is
    // the one choke point for live messages, so nothing else can leak them.
    if (
      (event.type === 'message.created' || event.type === 'message.updated') &&
      event.payload.message.privateTo
    ) {
      this.sendToUser(event.payload.message.privateTo, event);
      return;
    }
    const frame = JSON.stringify(event);
    for (const [userId, sockets] of this.web) {
      if (userId === opts.exceptUserId) continue;
      for (const s of sockets) send(s, frame);
    }
  }

  sendToUser(userId: string, event: ServerToWeb): void {
    const frame = JSON.stringify(event);
    for (const s of this.web.get(userId) ?? []) send(s, frame);
  }

  sendTo(socket: WebSocket, event: ServerToWeb): void {
    send(socket, JSON.stringify(event));
  }

  /** Ping every interval; terminate sockets that missed the previous pong. */
  startKeepalive(intervalMs = 30_000): void {
    this.keepalive = setInterval(() => {
      for (const sockets of [
        ...this.web.values(),
        ...[...this.helpers.values()].map((h) => new Set([h])),
      ]) {
        for (const s of sockets) {
          if (s.junto && !s.junto.alive) {
            s.terminate();
            continue;
          }
          if (s.junto) s.junto.alive = false;
          s.ping();
        }
      }
    }, intervalMs);
    this.keepalive.unref();
  }

  close(): void {
    clearInterval(this.keepalive);
    for (const sockets of this.web.values()) for (const s of sockets) s.terminate();
    for (const s of this.helpers.values()) s.terminate();
    this.web.clear();
    this.helpers.clear();
  }
}

function send(socket: WebSocket, frame: string): void {
  if (socket.readyState === socket.OPEN) socket.send(frame);
}
