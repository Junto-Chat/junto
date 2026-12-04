import websocket from '@fastify/websocket';
import compress from '@fastify/compress';
import { constants as zlib } from 'node:zlib';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { registerIdentity, tailscaleHeaders, type IdentitySource } from './auth/identity';
import { PRODUCTION_ORIGIN_POLICY, registerOriginCheck, type OriginPolicy } from './auth/origin';
import type { Config } from './config';
import { dbPath, openDb, type Db } from './db';
import type { UserRow } from './db/users';
import { startRetention } from './jobs/retention';
import { registerErrorHandler } from './http-errors';
import { loggerOptions } from './logger';
import { createRepoService } from './tables/repo-service';
import { tableReady, startAllWatchers, wireWatchers } from './tables/lifecycle';
import { registerFileRoutes } from './routes/files';
import { registerGitRoutes } from './routes/git';
import { registerBrokerRoutes } from './routes/broker';
import { registerUploadRoutes } from './routes/uploads';
import { createBroker } from './broker/broker-service';
import { createConversations } from './ai/conversations';
import { registerCollabRoutes } from './routes/collab';
import { registerWhisperRoutes } from './routes/whispers';
import { registerGitHubRoutes } from './routes/github';
import { registerSetupRoutes } from './routes/setup';
import { createSetupService } from './setup/setup-service';
import { createSnapshotService } from './snapshots/service';
import { createRunService } from './ai/run-service';
import { registerRunRoutes } from './routes/runs';
import { registerInstallRoutes } from './routes/install';
import { registerOnboardingRoutes } from './routes/onboarding';
import { registerSessionRoutes } from './routes/sessions';
import { registerManifestRoute } from './routes/manifest';
import { registerBuildRoute } from './routes/build';
import { createPortsService } from './runtime/ports';
import { presenceEvent } from './ws/presence';
import { registerSnapshotRoutes } from './routes/snapshots';
import { registerHello } from './routes/hello';
import { registerMeRoutes } from './routes/me';
import { registerAgentRoutes } from './routes/agents';
import { registerMessageRoutes } from './routes/messages';
import { registerTableRoutes } from './routes/tables';
import { registerStatic } from './routes/static';
import { createServices, type Services } from './services';
import { registerWsRoute } from './ws/route';

declare module 'fastify' {
  interface FastifyRequest {
    /** The users row for the identified tailnet user (null only on public routes). */
    user: UserRow | null;
  }
  interface FastifyInstance {
    services: Services;
  }
}

/** Dependencies injected into the app. Production uses the defaults; dev and tests override. */
export type AppDeps = {
  identitySource?: IdentitySource;
  originPolicy?: OriginPolicy;
  db?: Db;
  now?: () => number;
  /** GitHub HTTP calls (tests pass a fake). */
  fetch?: typeof fetch;
  /** Background jobs (retention, keepalive). Tests turn them off. */
  jobs?: boolean;
  /** File watchers. Tests turn them off unless they test them. */
  watch?: boolean;
  /** Seed an empty "round-table" for the first person to sign in (ADR 0054). Production only. */
  defaultTable?: boolean;
};

export async function buildApp(config: Config, deps: AppDeps = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: loggerOptions(config.logLevel), bodyLimit: 3 * 1024 * 1024 });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);

  const db = deps.db ?? openDb(dbPath(config.dataDir));
  const svc = createServices(config, db, deps.now ?? Date.now, deps.fetch ?? fetch);
  svc.watchEnabled = deps.watch ?? deps.jobs ?? true;
  svc.repos = createRepoService(svc, { onReady: (table) => tableReady(svc, table) });
  svc.setup = createSetupService(svc);
  svc.snap = createSnapshotService(svc);
  svc.ai = createRunService(svc);
  svc.broker = createBroker(svc);
  svc.convos = createConversations(svc);
  svc.ports = createPortsService(svc);
  svc.broadcastPresence = () => svc.hub.broadcast(presenceEvent(svc));
  // Runs left queued or running by a previous server process can't finish now.
  svc.ai.recoverAfterRestart();
  svc.log = (msg, err) => app.log.warn(err, msg);
  wireWatchers(svc);
  svc.watchers.on('error', (err) => app.log.warn(err, 'file watcher error'));
  app.decorate('services', svc);

  // Order matters: identity (401), cross-site checks (403/415), then the users row.
  registerIdentity(app, deps.identitySource ?? tailscaleHeaders);
  registerOriginCheck(app, deps.originPolicy ?? PRODUCTION_ORIGIN_POLICY);
  app.decorateRequest('user', null);
  app.addHook('onRequest', (req, _reply, done) => {
    if (req.identity) req.user = svc.users.upsert(req.identity);
    done();
  });
  if (deps.defaultTable) {
    // Once per install, on the first signed-in request. Deleting or archiving it later keeps it gone.
    let seeding = false;
    app.addHook('preHandler', async (req) => {
      if (!req.user || seeding || svc.settings.get('defaultTableSeeded', false)) return;
      seeding = true;
      try {
        svc.settings.set('defaultTableSeeded', true);
        if (svc.tables.listFor(req.user.id, true).length === 0)
          await svc.repos.createTable('round-table', req.user.id, null);
      } catch (e) {
        svc.settings.set('defaultTableSeeded', false);
        req.log.warn(e, 'default table');
      } finally {
        seeding = false;
      }
    });
  }

  // An upgrade request that gets an ordinary HTTP reply (401/403/400) was refused. Close its
  // socket once the reply is written, or it stays open (it's detached from the HTTP server).
  // Accepted upgrades never send a reply, so they don't reach this hook.
  app.addHook('onSend', (req, reply, payload, done) => {
    if (req.headers.upgrade?.toLowerCase() === 'websocket') {
      void reply.header('connection', 'close');
      reply.raw.once('finish', () => req.raw.socket.destroy());
    }
    done(null, payload);
  });
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });
  // API responses over 1 KB go out compressed (message pages, file trees). Fast brotli settings: this
  // runs per request. Build files come pre-compressed (routes/static.ts), uploads are already images.
  await app.register(compress, {
    threshold: 1024,
    encodings: ['br', 'gzip'],
    brotliOptions: { params: { [zlib.BROTLI_PARAM_QUALITY]: 4 } },
  });

  app.get('/api/health', () => ({ ok: true }));
  registerMeRoutes(app, svc);
  registerAgentRoutes(app, svc);
  registerTableRoutes(app, svc);
  registerMessageRoutes(app, svc);
  registerFileRoutes(app, svc);
  registerSetupRoutes(app, svc);
  registerGitHubRoutes(app, svc);
  registerGitRoutes(app, svc);
  registerBrokerRoutes(app, svc);
  registerUploadRoutes(app, svc);
  registerCollabRoutes(app, svc);
  registerWhisperRoutes(app, svc);
  registerSnapshotRoutes(app, svc);
  registerRunRoutes(app, svc);
  registerInstallRoutes(app, svc);
  registerOnboardingRoutes(app, svc);
  registerSessionRoutes(app, svc);
  registerManifestRoute(app, svc);
  registerBuildRoute(app, config.publicDir);
  registerWsRoute(app, svc);
  // The built UI replaces the M1 hello page; keep it as a diagnostic when there's no build.
  if (!(await registerStatic(app, config.publicDir))) registerHello(app);

  if (deps.jobs !== false) {
    let stopRetention: (() => void) | undefined;
    app.addHook('onReady', (done) => {
      svc.hub.startKeepalive();
      stopRetention = startRetention(svc.tables, svc.messages, {
        now: svc.now,
        onError: (err) => app.log.error(err, 'retention job failed'),
      });
      done();
    });
    // Daily snapshot pruning (ADR 0012), first run an hour after start.
    let pruneTimer: NodeJS.Timeout | undefined;
    app.addHook('onReady', (done) => {
      const run = () =>
        void svc.snap
          .pruneAll()
          .catch((err: unknown) => app.log.warn(err, 'snapshot pruning failed'));
      pruneTimer = setTimeout(
        function tick() {
          run();
          pruneTimer = setTimeout(tick, 24 * 60 * 60 * 1000).unref();
        },
        60 * 60 * 1000,
      ).unref();
      done();
    });
    const heartbeats = setInterval(() => svc.ai.checkHeartbeats(), 15_000);
    heartbeats.unref();
    app.addHook('onClose', (_app, done) => {
      stopRetention?.();
      clearTimeout(pruneTimer);
      clearInterval(heartbeats);
      done();
    });
  }
  if (svc.watchEnabled) {
    app.addHook('onReady', async () => {
      await startAllWatchers(svc, (msg, err) => app.log.warn(err, msg));
      await svc.setup
        .start(config.watchPoll)
        .catch((err: unknown) => app.log.warn(err, 'setup watcher failed'));
      await svc.ports
        .start(config.watchPoll)
        .catch((err: unknown) => app.log.warn(err, 'ports watcher failed'));
    });
  }
  app.addHook('onClose', async () => {
    svc.ai.stop();
    await svc.ports.stop();
    svc.snap.scheduler.stop();
    await svc.setup.stop();
    await svc.watchers.closeAll();
    svc.hub.close();
    if (!deps.db) db.close();
  });

  return app;
}
