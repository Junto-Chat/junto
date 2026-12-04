import {
  AgentList,
  AgentParams,
  agentEfforts,
  type AgentAuth,
  KEY_ONLY_PROVIDERS,
  PROVIDER_KEY,
  OpenRouterModelList,
  type AgentEffort,
  type AgentProvider,
  CreateAgent,
  makeEvent,
  MAX_AGENTS,
  MyAgentList,
  MyAgent,
  OkResponse,
  SetMainAgent,
  TableIdParams,
  UpdateAgent,
} from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { toAgent, type AgentRow } from '../db/agents';
import { mirrorPrimaryAgent } from '../db/users';
import { badRequest, notFound } from '../http-errors';
import { createOpenRouterModels } from '../ai/openrouter-models';
import type { Services } from '../services';

/** ADR 0045: people's AI agents. Everyone sees the list; only owners change their own. */
export function registerAgentRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const mine = (a: AgentRow) => ({
    ...toAgent(a),
    character: a.character ?? '',
    model: a.model,
    effort: a.effort,
    auth: a.auth,
  });
  /** ADR 0050: DeepSeek and OpenRouter only take keys; Ollama needs none. */
  const authFor = (provider: AgentProvider, auth: AgentAuth | null): AgentAuth | null =>
    KEY_ONLY_PROVIDERS.includes(provider)
      ? 'apiKey'
      : PROVIDER_KEY[provider] === 'none'
        ? null
        : auth;
  const openRouter = createOpenRouterModels();
  const checkModel = (
    provider: AgentProvider,
    model: string | null,
    effort: AgentEffort | null,
  ) => {
    if (
      (provider === 'opencode' || provider === 'openrouter') &&
      model &&
      !/^[^/]+\/.+$/.test(model)
    ) {
      throw badRequest('OpenCode models use a provider/model ID');
    }
    if (effort && !agentEfforts(provider, model).includes(effort)) {
      throw badRequest('Choose an effort supported by the selected model');
    }
  };
  const changed = (a?: AgentRow) => {
    // The first agent is also the user's "AI": keep the users row in step.
    if (a && a.id === a.owner_id) mirrorPrimaryAgent(svc.db, a);
    svc.hub.broadcast(makeEvent('agents.updated', { agents: svc.agents.list().map(toAgent) }));
  };
  const own = (agentId: string, userId: string) => {
    const a = svc.agents.live(agentId);
    if (!a || a.owner_id !== userId) throw notFound('agent not found');
    return a;
  };

  r.get(
    '/api/models/openrouter',
    { schema: { response: { 200: OpenRouterModelList } } },
    async () => {
      try {
        return { models: await openRouter.get() };
      } catch (e) {
        logListError(e);
        return { models: [] };
      }
    },
  );
  const logListError = (e: unknown) => app.log.warn({ err: e }, 'OpenRouter model list failed');

  r.get('/api/agents', { schema: { response: { 200: AgentList } } }, () => ({
    agents: svc.agents.list().map(toAgent),
  }));

  r.get('/api/me/agents', { schema: { response: { 200: MyAgentList } } }, (req) => ({
    agents: svc.agents.ofOwner(req.user!.id).map(mine),
    // What your helper can run, while it's connected.
    providers: svc.hub.hasHelper(req.user!.id) ? svc.helperStatus.providers(req.user!.id) : [],
  }));

  r.post(
    '/api/me/agents',
    { schema: { body: CreateAgent, response: { 201: MyAgent } } },
    (req, reply) => {
      const me = req.user!.id;
      if (svc.agents.ofOwner(me).length >= MAX_AGENTS)
        throw badRequest(`You can have up to ${MAX_AGENTS} agents.`);
      checkModel(req.body.provider, req.body.model ?? null, req.body.effort ?? null);
      const a = svc.agents.create(me, {
        ...req.body,
        auth: authFor(req.body.provider, req.body.auth ?? null),
      });
      changed(a);
      void reply.code(201);
      return mine(a);
    },
  );

  r.patch(
    '/api/me/agents/:agentId',
    { schema: { params: AgentParams, body: UpdateAgent, response: { 200: MyAgent } } },
    (req) => {
      const current = own(req.params.agentId, req.user!.id);
      const provider = req.body.provider ?? current.provider;
      const model =
        req.body.model !== undefined
          ? req.body.model
          : provider === current.provider
            ? current.model
            : null;
      const sameModel = provider === current.provider && model === current.model;
      const effort =
        req.body.effort !== undefined ? req.body.effort : sameModel ? current.effort : null;
      checkModel(provider, model, effort);
      const auth = authFor(provider, req.body.auth !== undefined ? req.body.auth : current.auth);
      const a = svc.agents.update(current.id, { ...req.body, model, effort, auth })!;
      changed(a);
      return mine(a);
    },
  );

  r.delete(
    '/api/me/agents/:agentId',
    { schema: { params: AgentParams, response: { 200: OkResponse } } },
    (req) => {
      const a = own(req.params.agentId, req.user!.id);
      if (a.id === a.owner_id)
        throw badRequest('Your first AI stays; rename or change it instead.');
      svc.agents.archive(a.id);
      changed();
      return { ok: true as const };
    },
  );

  r.put(
    '/api/tables/:id/main-agent',
    { schema: { params: TableIdParams, body: SetMainAgent, response: { 200: OkResponse } } },
    (req) => {
      if (!svc.tables.get(req.params.id)) throw notFound('table not found');
      const a = own(req.body.agentId, req.user!.id);
      svc.agents.setMainAt(req.params.id, req.user!.id, a.id);
      return { ok: true as const };
    },
  );
}
