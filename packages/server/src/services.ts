import type { Config } from './config';
import type { Db } from './db';
import { createBrokerDb } from './db/broker';
import { createAttachments } from './db/attachments';
import { createGitHubConnections } from './db/github';
import { createHelperStatus } from './db/helper-status';
import { createMembers } from './db/members';
import { createRuns } from './db/runs';
import { createSessions } from './db/sessions';
import { createMessages } from './db/messages';
import { createTables } from './db/tables';
import { createSettings } from './db/settings';
import { createSetupRuns } from './db/setup-runs';
import { createSnapshots } from './db/snapshots';
import { createAgents } from './db/agents';
import { createUsers } from './db/users';
import { createGitHubService, type Fetch } from './github/github-service';
import type { RunService } from './ai/run-service';
import type { Broker } from './broker/broker-service';
import type { Conversations } from './ai/conversations';
import { deployPost, type DeployPost } from './broker/deploy-post';
import type { RepoService } from './tables/repo-service';
import type { SetupService } from './setup/setup-service';
import type { SnapshotService } from './snapshots/service';
import type { PortsService } from './runtime/ports';
import { TableWatchers } from './watch/table-watcher';
import { appNodeStatus } from './system/tailscale';
import { Hub } from './ws/hub';

/** Everything routes and jobs need, built once per app. */
export function createServices(
  config: Config,
  db: Db,
  now: () => number,
  fetchImpl: Fetch = fetch,
) {
  return {
    config,
    db,
    now,
    users: createUsers(db, now),
    agents: createAgents(db, now),
    tables: createTables(db, config.workspaceDir, now),
    messages: createMessages(db, now),
    members: createMembers(db, now),
    setupRuns: createSetupRuns(db, now),
    snapshots: createSnapshots(db),
    runs: createRuns(db, now),
    sessions: createSessions(db, now),
    helperStatus: createHelperStatus(db, now),
    settings: createSettings(db),
    brokerDb: createBrokerDb(db, now),
    attachments: createAttachments(db, now),
    /** POSTs a table's deploy hook (ADR 0028). Tests stub it. */
    deployPost: deployPost satisfies DeployPost,
    github: createGitHubService({
      clientId: config.githubClientId,
      dataDir: config.dataDir,
      connections: createGitHubConnections(db, now),
      fetch: fetchImpl,
      now,
    }),
    hub: new Hub(),
    watchers: new TableWatchers({ poll: config.watchPoll }),
    /** Set by buildApp (it needs the services itself). */
    repos: undefined as unknown as RepoService,
    setup: undefined as unknown as SetupService,
    snap: undefined as unknown as SnapshotService,
    ai: undefined as unknown as RunService,
    broker: undefined as unknown as Broker,
    convos: undefined as unknown as Conversations,
    ports: undefined as unknown as PortsService,
    /** The app node's own tailnet status (tests stub it). */
    appNode: appNodeStatus,
    /** How long a run survives its helper disconnecting (PLAN 6.5). Tests shorten it. */
    helperGraceMs: 60_000,
    /** How long a Stop waits for the helper to confirm before the server ends the run itself (ADR 0036). */
    cancelTimeoutMs: 10_000,
    /** Broadcast the presence list (set by buildApp). */
    broadcastPresence: () => {},
    /** Log hook for background work (set by buildApp). */
    log: undefined as ((msg: string, err?: unknown) => void) | undefined,
    /** Whether file watchers run (tests turn them off unless they test them). */
    watchEnabled: true,
  };
}
export type Services = ReturnType<typeof createServices>;
