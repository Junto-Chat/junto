import {
  ApiError,
  CreateMessage,
  makeEvent,
  MAX_REACTION_KINDS,
  Message,
  MessageIdParams,
  MessagePage,
  MessagePageQuery,
  parseMentions,
  SetReaction,
  TableIdParams,
} from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { badRequest, conflict, notFound } from '../http-errors';
import type { Services } from '../services';
import { toAttachment } from '../uploads/upload-service';

export function registerMessageRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/api/tables/:id/messages',
    {
      schema: {
        params: TableIdParams,
        querystring: MessagePageQuery,
        response: { 200: MessagePage, 404: ApiError },
      },
    },
    (req) => {
      const tableId = req.params.id;
      if (!svc.tables.get(tableId)) throw notFound('table not found');
      const { before, limit, sinceCompression } = req.query;
      const handoff =
        sinceCompression && !before ? svc.runs.latestHandoff(tableId, req.user!.id) : undefined;
      if (!handoff) return svc.messages.page(tableId, before, limit);

      const compressionTriggerId = handoff.trigger_message_id;
      let compressionCutoff = handoff.chat_cutoff_message_id;
      // Older handoffs did not record a chat cutoff. Set it once when first opened.
      if (!compressionCutoff) {
        compressionCutoff = svc.messages.compressionChatCutoff(tableId, compressionTriggerId);
        svc.runs.saveChatCutoff(handoff.id, compressionCutoff);
      }
      return {
        ...svc.messages.page(tableId, before, limit, compressionCutoff),
        compressionCutoff,
        compressionTriggerId,
      };
    },
  );

  r.post(
    '/api/tables/:id/messages',
    {
      schema: {
        params: TableIdParams,
        body: CreateMessage,
        response: { 201: Message, 400: ApiError, 404: ApiError, 409: ApiError },
      },
    },
    (req, reply) => {
      const table = svc.tables.get(req.params.id);
      if (!table) throw notFound('table not found');
      if (table.archived) throw conflict('table is archived');

      const body = req.body.body.trim();
      if (req.body.replyTo) {
        const parent = svc.messages.get(req.body.replyTo);
        // Never a reply to someone else's whisper (ADR 0034): its text would reach the replier's AI.
        if (
          !parent ||
          parent.tableId !== table.id ||
          (parent.privateTo && parent.privateTo !== req.user!.id)
        ) {
          throw badRequest('replyTo must be a message in this table');
        }
      }
      // Keep only mentions of real users (ADR 0007).
      // Keep mentions of real people and live agents (ADR 0045: an AI mention names an agent).
      const mentions = parseMentions(body).filter((m) =>
        m.kind === 'ai' ? svc.agents.live(m.userId) : svc.users.get(m.userId),
      );
      // Attachments: your own uploads to this table, not yet sent (ADR 0031).
      const ids = [...new Set(req.body.attachmentIds ?? [])];
      const rows = ids.map((id) => svc.attachments.get(id));
      if (
        rows.some(
          (a) => !a || a.table_id !== table.id || a.uploader_id !== req.user!.id || a.message_id,
        )
      ) {
        throw badRequest('attachments must be your own new uploads to this table');
      }
      const attachments = rows.map((a) => toAttachment(a!));
      const meta = {
        ...(mentions.length > 0 ? { mentions } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
      };

      const message = svc.messages.create({
        tableId: table.id,
        kind: 'chat',
        authorUserId: req.user!.id,
        body,
        meta: Object.keys(meta).length > 0 ? meta : null,
        replyTo: req.body.replyTo ?? null,
      });
      for (const a of attachments) svc.attachments.attach(a.id, message.id);
      // The author has read their own message.
      svc.members.markRead(table.id, req.user!.id, message.id);
      svc.hub.broadcast(makeEvent('message.created', { message }, table.id));
      // A mention of the author's own AI creates a run; others' AIs get a note (SPEC F4, §3.2).
      svc.ai.onChatMessage(message, req.user!, { noAi: req.body.noAi === true });
      void reply.code(201);
      return message;
    },
  );

  // ADR 0042: add or remove your own emoji reaction. It's a message.updated, never a new message,
  // so it doesn't count as unread, ping anyone, or start an AI turn.
  r.post(
    '/api/messages/:id/reactions',
    {
      schema: {
        params: MessageIdParams,
        body: SetReaction,
        response: { 200: Message, 400: ApiError, 404: ApiError, 409: ApiError },
      },
    },
    (req) => {
      const message = svc.messages.get(req.params.id);
      // Someone else's whisper doesn't exist as far as you're concerned (ADR 0034).
      if (!message || (message.privateTo && message.privateTo !== req.user!.id))
        throw notFound('message not found');
      if (message.kind !== 'chat' && message.kind !== 'ai')
        throw badRequest('only chat messages and AI replies take reactions');
      if (svc.tables.get(message.tableId)?.archived) throw conflict('table is archived');
      const ok = svc.messages.setReaction(
        message,
        req.user!.id,
        req.body.emoji,
        req.body.on,
        MAX_REACTION_KINDS,
      );
      if (!ok) throw badRequest(`at most ${MAX_REACTION_KINDS} different emoji per message`);
      const updated = svc.messages.get(message.id)!;
      svc.hub.broadcast(makeEvent('message.updated', { message: updated }, message.tableId));
      return updated;
    },
  );
}
