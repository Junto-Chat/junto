import { HelperToServer, WebToServer, type ServerToWeb } from '@junto/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import type { Services } from '../services';
import { presenceEvent } from './presence';

const MAX_FRAME_BYTES = 256 * 1024;

function rawToString(data: Buffer | ArrayBuffer | Buffer[]): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data).toString('utf8');
}

/** Parse one frame with a schema. Invalid frames are logged (type only) and ignored. */
function parseFrame<T extends z.ZodType>(
  schema: T,
  data: Buffer | ArrayBuffer | Buffer[],
  isBinary: boolean,
  req: FastifyRequest,
): z.infer<T> | null {
  const text = isBinary ? null : rawToString(data);
  if (text === null || text.length > MAX_FRAME_BYTES) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    req.log.debug({ type: (raw as { type?: unknown })?.type }, 'invalid ws frame ignored');
    return null;
  }
  return parsed.data;
}

export function registerWsRoute(app: FastifyInstance, svc: Services): void {
  // Identity and Origin checks already ran in the onRequest hooks (ADR 0006).
  app.get(
    '/ws',
    {
      websocket: true,
      schema: { querystring: z.object({ client: z.enum(['web', 'helper']).default('web') }) },
    },
    (socket, req) => {
      const user = req.user!;
      const { client } = req.query as { client: 'web' | 'helper' };
      if (client === 'helper') handleHelper(socket, req, user.id);
      else handleWeb(socket, req, user.id);
    },
  );

  function handleHelper(socket: WebSocket, req: FastifyRequest, userId: string) {
    const prev = svc.hub.setHelper(userId, socket);
    prev?.close(4001, 'replaced by a newer helper');
    svc.ai.onHelperConnected(userId);
    socket.on('message', (data, isBinary) => {
      const ev = parseFrame(HelperToServer, data as Buffer, isBinary, req);
      if (ev)
        svc.ai
          .onHelperEvent(userId, ev)
          .catch((err: unknown) => req.log.error(err, 'helper event failed'));
    });
    socket.on('close', () => {
      if (svc.hub.removeHelper(userId, socket)) svc.ai.onHelperDisconnected(userId);
    });
  }

  function handleWeb(socket: WebSocket, req: FastifyRequest, userId: string) {
    if (svc.hub.addWeb(userId, socket)) svc.broadcastPresence();
    else svc.hub.sendTo(socket, presenceEvent(svc));
    // Current AI statuses for the new tab.
    // ADR 0045: one per agent.
    for (const a of svc.agents.list()) {
      const running = svc.runs.runningOfAgent(a.id);
      const ev: ServerToWeb = {
        type: 'ai.status',
        payload: {
          ownerId: a.owner_id,
          agentId: a.id,
          status: svc.ai.aiStatus(a.id),
          queue: svc.runs.queuedOfAgent(a.id),
          tableId: running[0]?.table_id ?? null,
          tableIds: running.map((r) => r.table_id),
        },
        ts: Date.now(),
      };
      svc.hub.sendTo(socket, ev);
    }
    socket.on('message', (data, isBinary) => {
      const ev = parseFrame(WebToServer, data as Buffer, isBinary, req);
      if (!ev) return;
      const table = ev.tableId ? svc.tables.get(ev.tableId) : undefined;
      if (!table) return;
      switch (ev.type) {
        case 'typing':
          if (table.archived) return;
          svc.ai.onTyping(table.id, userId); // ADR 0039: an untagged reply waits while you type
          svc.hub.broadcast(
            { type: 'typing', tableId: table.id, payload: { userId }, ts: Date.now() },
            { exceptUserId: userId },
          );
          return;
        case 'table.read':
          svc.members.markRead(table.id, userId, ev.payload.lastReadMessageId);
          return;
      }
    });
    socket.on('close', () => {
      if (svc.hub.removeWeb(userId, socket)) svc.broadcastPresence();
    });
  }
}
