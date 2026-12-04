import {
  CreateWhisper,
  makeEvent,
  Message,
  MessagePage,
  MessagePageQuery,
  parseMentions,
  ShareWhisper,
  TableIdParams,
} from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { badRequest, conflict, notFound } from '../http-errors';
import type { Services } from '../services';
import { toAttachment } from '../uploads/upload-service';

/**
 * Whispers (ADR 0034): a private conversation with your own AIs at a table. The queries filter by
 * private_to, and the hub sends private messages only to their owner.
 */
export function registerWhisperRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const table = (id: string) => {
    const t = svc.tables.get(id);
    if (!t) throw notFound('table not found');
    return t;
  };

  r.get(
    '/api/tables/:id/whispers',
    {
      schema: {
        params: TableIdParams,
        querystring: MessagePageQuery,
        response: { 200: MessagePage },
      },
    },
    (req) =>
      svc.messages.whispers(
        table(req.params.id).id,
        req.user!.id,
        req.query.before,
        req.query.limit,
      ),
  );

  // Run the tagged agents privately, defaulting to the owner's main agent.
  r.post(
    '/api/tables/:id/whispers',
    { schema: { params: TableIdParams, body: CreateWhisper, response: { 201: Message } } },
    (req, reply) => {
      const t = table(req.params.id);
      if (t.archived) throw conflict('table is archived');
      const me = req.user!.id;
      const body = req.body.body.trim();
      const mentions = parseMentions(body).filter((m) => m.kind === 'ai');
      const agentIds = mentions.map((m) => m.userId);
      if (agentIds.some((id) => svc.agents.live(id)?.owner_id !== me)) {
        throw badRequest('you can only tag your own active AIs in a whisper');
      }
      if (agentIds.length === 0) agentIds.push(svc.agents.mainAt(t.id, me));
      const ids = [...new Set(req.body.attachmentIds ?? [])];
      const rows = ids.map((id) => svc.attachments.get(id));
      if (rows.some((a) => !a || a.table_id !== t.id || a.uploader_id !== me || a.message_id)) {
        throw badRequest('attachments must be your own new uploads to this table');
      }
      const attachments = rows.map((a) => toAttachment(a!));
      const meta = {
        ...(mentions.length > 0 ? { mentions } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
      };
      const message = svc.messages.create({
        tableId: t.id,
        kind: 'chat',
        authorUserId: me,
        body,
        meta: Object.keys(meta).length > 0 ? meta : null,
        privateTo: me,
      });
      for (const a of attachments) svc.attachments.attach(a.id, message.id);
      svc.hub.broadcast(makeEvent('message.created', { message }, t.id)); // the hub sends it only to you
      svc.ai.checkAutoCompress(t.id, me);
      for (const agentId of agentIds) {
        svc.runs.create({
          tableId: t.id,
          ownerId: me,
          agentId,
          triggerMessageId: message.id,
          privateTo: me,
        });
      }
      svc.ai.dispatch(me);
      void reply.code(201);
      return message;
    },
  );

  // Bring an outcome to the table: posted as your AI, publicly.
  r.post(
    '/api/tables/:id/whispers/share',
    { schema: { params: TableIdParams, body: ShareWhisper, response: { 201: Message } } },
    (req, reply) => {
      const t = table(req.params.id);
      if (t.archived) throw conflict('table is archived');
      const message = svc.messages.create({
        tableId: t.id,
        kind: 'ai',
        aiOwnerId: req.user!.id,
        body: req.body.text.trim(),
        meta: { ai: { streaming: false, status: 'completed' }, sharedFromWhisper: true },
      });
      svc.hub.broadcast(makeEvent('message.created', { message }, t.id));
      svc.ai.checkAutoCompress(t.id, req.user!.id);
      void reply.code(201);
      return message;
    },
  );
}
