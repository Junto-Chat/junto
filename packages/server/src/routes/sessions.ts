import {
  ApiError,
  OkResponse,
  TableIdParams,
  TablePorts,
  ServiceLogs,
  ServicePortParams,
  ServerSettings,
  SessionCommand,
  SessionList,
  SessionParams,
  TableUsage,
  UsageQuery,
} from '@junto/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { sshAlias } from '../ai/context';
import { firstHeader } from '../auth/identity';
import { HttpError, notFound } from '../http-errors';
import type { Services } from '../services';
import { roomName, ROOM_NAME_KEY } from '../room';
import { RETENTION_KEY } from '../snapshots/service';
import stripAnsi from 'strip-ansi';
import { assertRuntimeDir } from '../fs/safe-path';
import { readUntrusted } from '../fs/untrusted';

export function registerSessionRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const table = (id: string) => {
    const row = svc.tables.get(id);
    if (!row) throw notFound('table not found');
    return row;
  };

  // The owner's own sessions in this table (SPEC §6.3, ADR 0020).
  r.get(
    '/api/tables/:id/sessions',
    { schema: { params: TableIdParams, response: { 200: SessionList } } },
    (req) => ({
      sessions: svc.sessions.list(table(req.params.id).id, req.user!.id).map((s) => ({
        id: s.id,
        status: s.status,
        startedAt: s.started_at,
        endedAt: s.ended_at,
        handoffSummary: s.handoff_summary,
        resumable: s.status === 'archived' && !!s.claude_session_id,
        agentId: s.agent_id,
      })),
    }),
  );

  // ADR 0037: `/new` starts with no earlier context; `/compress` carries a summary over. From the
  // whisper panel (`private`), their notes stay in your whisper.
  const sessionCommand = { params: TableIdParams, body: SessionCommand.nullish() };
  r.post(
    '/api/tables/:id/sessions/new',
    { schema: { ...sessionCommand, response: { 200: OkResponse, 409: ApiError } } },
    (req) => {
      const me = req.user!.id;
      svc.ai.startFresh(table(req.params.id).id, me, req.body?.private ? me : null);
      return { ok: true as const };
    },
  );
  r.post(
    '/api/tables/:id/sessions/compress',
    { schema: { ...sessionCommand, response: { 200: OkResponse, 409: ApiError } } },
    (req) => {
      const me = req.user!.id;
      svc.ai.requestHandoff(table(req.params.id).id, me, req.body?.private ? me : null);
      return { ok: true as const };
    },
  );

  // ADR 0047: what your own AIs cost here, so compression and model choices rest on numbers.
  r.get(
    '/api/tables/:id/usage',
    { schema: { params: TableIdParams, querystring: UsageQuery, response: { 200: TableUsage } } },
    (req) => {
      const tableId = table(req.params.id).id;
      const me = req.user!.id;
      const days = req.query.days;
      const totals = new Map(
        svc.runs
          .usageTotals(tableId, me, Date.now() - days * 86_400_000)
          .map((t) => [t.agent_id, t]),
      );
      const agents = svc.agents.ofOwner(me).flatMap(({ id }) => {
        const t = totals.get(id);
        const session = svc.sessions.getActive(tableId, id);
        if (!t && !session?.context_tokens) return [];
        return [
          {
            agentId: id,
            turns: t?.turns ?? 0,
            handoffs: t?.handoffs ?? 0,
            costUsd: t?.cost ?? 0,
            inputTokens: t?.input ?? 0,
            ...(t?.unclassified_input ? { unclassifiedInputTokens: t.unclassified_input } : {}),
            outputTokens: t?.output ?? 0,
            cacheReadTokens: t?.cache_read ?? 0,
            cacheWriteTokens: t?.cache_write ?? 0,
            contextTokens: session?.context_tokens ?? null,
          },
        ];
      });
      return { days, agents };
    },
  );

  r.post(
    '/api/tables/:id/sessions/:sid/resume',
    { schema: { params: SessionParams, response: { 200: OkResponse } } },
    (req) => {
      const rm = table(req.params.id);
      const s = svc.sessions.get(req.params.sid);
      if (!s || s.table_id !== rm.id || s.owner_id !== req.user!.id)
        throw notFound('session not found');
      if (!s.claude_session_id)
        throw new HttpError(409, 'That session never ran, so there is nothing to resume.');
      if (svc.runs.runningAt(s.agent_id, rm.id))
        throw new HttpError(409, 'Wait until your AI finishes its current run at this table.');
      svc.sessions.resume(s.id, rm.id);
      return { ok: true as const };
    },
  );

  // Listening ports in the workspace (SPEC F8), marked when they belong to this table.
  r.get(
    '/api/tables/:id/ports',
    { schema: { params: TableIdParams, response: { 200: TablePorts } } },
    (req: FastifyRequest<{ Params: { id: string } }>) => {
      const rm = table(req.params.id);
      const { ts, ports, served } = svc.ports.get();
      const host = (firstHeader(req, 'x-forwarded-host') ?? firstHeader(req, 'host') ?? '')
        .toLowerCase()
        .replace(/:\d+$/, '');
      const tailnet = /\.ts\.net$/.test(host) ? host.split('.').slice(1).join('.') : null;
      const alias = sshAlias(svc, host);
      const prefix = `/workspace/${rm.slug}`;
      return {
        ts,
        workspaceHost: tailnet ? `${alias}.${tailnet}` : alias,
        ports: ports.map((p) => ({
          ...p,
          // Its folder is in the table's repo, or it was started from there (a database a setup
          // script started keeps running from its data folder under /home/dev).
          inTable: [p.cwd, p.startedIn].some(
            (d) => !!d && (d === prefix || d.startsWith(`${prefix}/`)),
          ),
        })),
        served,
      };
    },
  );

  // A service's recent output (Services tab): written by the workspace reporter, so untrusted text —
  // read symlink-safe and size-capped, colour codes stripped.
  r.get(
    '/api/tables/:id/services/:port/logs',
    { schema: { params: ServicePortParams, response: { 200: ServiceLogs } } },
    async (req) => {
      table(req.params.id);
      const text = await assertRuntimeDir(svc.config.workspaceDir, 'logs')
        .then((dir) => readUntrusted(dir, `${req.params.port}.log`, 128 * 1024))
        .then((raw) => (raw === null ? null : stripAnsi(raw)))
        .catch(() => null); // no logs folder yet
      return { port: req.params.port, text };
    },
  );

  // Server settings (F9), host only.
  const host = (req: FastifyRequest) => {
    if (!svc.config.hostLogin || req.user!.tailnet_login !== svc.config.hostLogin)
      throw new HttpError(403, 'Only the host can change server settings.');
  };
  const serverSettings = () => ({
    snapshotRetentionDays: svc.settings.get<number>(RETENTION_KEY, 7),
    roomName: roomName(svc),
  });
  r.get('/api/settings/server', { schema: { response: { 200: ServerSettings } } }, serverSettings);
  r.patch(
    '/api/settings/server',
    { schema: { body: ServerSettings.partial(), response: { 200: ServerSettings } } },
    (req) => {
      host(req);
      if (req.body.snapshotRetentionDays !== undefined)
        svc.settings.set(RETENTION_KEY, req.body.snapshotRetentionDays);
      if (req.body.roomName !== undefined) svc.settings.set(ROOM_NAME_KEY, req.body.roomName);
      return serverSettings();
    },
  );
}
