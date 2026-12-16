import path from 'node:path';
import {
  makeEvent,
  parseGitHubUrl,
  type AiBrokerResult,
  type AiGitRequest,
  type AiPullRequest,
  type AiPullRequestEdit,
  type ApprovalMeta,
  type ApprovalState,
  type DeployStatus,
} from '@junto/shared';
import type { ApprovalRow } from '../db/broker';
import { gitPanel, type Credentials } from '../git/panel';
import { tableGit } from '../git/safe-git';
import { badRequest, HttpError, notFound } from '../http-errors';
import { guardedRoot } from '../routes/files';
import { decrypt, encrypt, loadOrCreateKey } from '../secrets/crypto';
import type { Services } from '../services';
import { postSystem } from '../tables/repo-service';

/**
 * The AI git broker and deploy hooks (ADR 0028). Requests come from the `junto` CLI on the owner's
 * laptop (identity from tailscale serve) and are tied to the owner's running AI turn, which gives the table.
 */
export interface Broker {
  /** `junto git fetch|pull|push [<branch>]` from the AI. */
  aiGit(ownerId: string, req: AiGitRequest): Promise<AiBrokerResult>;
  /** `junto git pr <branch> '<title>' ['<body>']` from the AI (ADR 0055). */
  aiPullRequest(ownerId: string, req: AiPullRequest): Promise<AiBrokerResult>;
  /** `junto git pr-edit <number> ['<title>' ['<body>']]` from the AI (ADR 0055). */
  aiPullRequestEdit(ownerId: string, req: AiPullRequestEdit): Promise<AiBrokerResult>;
  /** `junto deploy` from the AI: always an approval card. */
  aiDeploy(ownerId: string, runId?: string): AiBrokerResult;
  /** `/deploy` from a human: runs now. */
  humanDeploy(userId: string, tableId: string): Promise<string>;
  /** The owner approves or declines a card. */
  decide(userId: string, approvalId: string, approve: boolean): Promise<void>;
  /** ADR 0059: a script deploy ended; if an AI asked for it and it failed, that AI gets a turn. */
  onScriptDeployEnded(setupRunId: string, ok: boolean, exitCode: number | null): void;
  /** `withUrl` only for the host (ADR 0028: the URL is a secret from everyone else). */
  deployStatus(tableId: string, withUrl: boolean): Promise<DeployStatus>;
  setDeployHook(tableId: string, url: string, insecure: boolean, userId: string): Promise<void>;
  removeDeployHook(tableId: string): void;
  /** ADR 0040: deploy through the webhook or by running a script in the workspace. */
  setDeployMode(tableId: string, mode: 'hook' | 'script', script?: string): void;
}

export function createBroker(svc: Services): Broker {
  let keyPromise: Promise<Buffer> | undefined;
  const key = () =>
    (keyPromise ??= loadOrCreateKey(path.join(svc.config.dataDir, 'secrets', 'token.key')));
  // ADR 0045: the agent behind a run, falling back to the owner's first agent.
  const aiName = (ownerId: string, runId?: string | null) => {
    const agentId = (runId ? svc.runs.get(runId)?.agent_id : undefined) ?? ownerId;
    return svc.agents.get(agentId)?.name ?? svc.users.get(ownerId)?.ai_name ?? 'AI';
  };
  const userName = (id: string) => svc.users.get(id)?.display_name ?? 'someone';
  const changed = (tableId: string) =>
    svc.hub.broadcast(makeEvent('git.changed', { tableId }, tableId));

  /** The owner's running turn: the only thing that says which table an AI request is for. */
  function currentTable(ownerId: string, runId?: string) {
    // With several turns running at once (ADR 0032) the CLI says which one is asking (JUNTO_RUN_ID).
    const running = svc.runs.runningAll(ownerId);
    const run = runId
      ? running.find((r) => r.id === runId)
      : running.length === 1
        ? running[0]
        : undefined;
    if (!runId && running.length > 1) {
      throw new HttpError(
        409,
        'Several of your AI turns are running; update junto (`junto update`) so it can tell which one is asking.',
      );
    }
    if (!run) {
      throw new HttpError(
        409,
        'No running AI turn for you. `junto git` and `junto deploy` only work while your AI is answering at a table.',
      );
    }
    const table = svc.tables.get(run.table_id);
    if (!table) throw notFound('table not found');
    return { run, table };
  }

  async function network(
    userId: string,
    tableId: string,
  ): Promise<{ url: string; creds: Credentials; repo: { owner: string; repo: string } }> {
    const table = svc.tables.get(tableId)!;
    const gh = table.remote_url ? parseGitHubUrl(table.remote_url) : null;
    if (!gh) throw badRequest('This table has no GitHub remote yet. Set it in the table settings.');
    const token = await svc.github.token(userId);
    if (!token) throw badRequest(`${userName(userId)} needs to connect GitHub first.`);
    return {
      url: gh.url,
      creds: { token, askpass: svc.config.askpassPath },
      repo: { owner: gh.owner, repo: gh.repo },
    };
  }

  async function withReconnect<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof HttpError && e.statusCode === 401) svc.github.markNeedsReconnect(userId);
      throw e;
    }
  }

  const defaultBranch = (tableId: string) => svc.tables.get(tableId)?.default_branch ?? 'main';

  // ---- approval cards ----
  function cardText(a: ApprovalRow, state: ApprovalState, result?: string): string {
    const who = aiName(a.owner_id, a.run_id);
    const what =
      a.kind === 'push'
        ? `push ${a.branch} to GitHub (as ${userName(a.owner_id)})`
        : 'redeploy this table’s app';
    switch (state) {
      case 'pending':
        return `${who} wants to ${what}. ${userName(a.owner_id)} can approve or decline.`;
      case 'declined':
        return `${userName(a.owner_id)} declined: ${who} wanted to ${what}.`;
      case 'running':
        return `${userName(a.owner_id)} approved: ${who} is about to ${what}…`;
      case 'done':
        return `${userName(a.owner_id)} approved. ${result ?? 'Done.'}`;
      case 'failed':
        return `${userName(a.owner_id)} approved, but it failed: ${result ?? 'unknown error'}`;
      case 'queued':
        return `${who} will ask to ${what} once the push succeeds.`;
    }
  }
  function cardMeta(
    a: ApprovalRow,
    state: ApprovalState,
    result?: string,
  ): { approval: ApprovalMeta } {
    return {
      approval: {
        id: a.id,
        kind: a.kind,
        ownerId: a.owner_id,
        ...(a.branch ? { branch: a.branch } : {}),
        state,
        ...(result ? { result: result.slice(0, 2000) } : {}),
      },
    };
  }
  function updateCard(a: ApprovalRow, state: ApprovalState, result?: string): void {
    if (!a.message_id) return;
    const m = svc.messages.setContent(
      a.message_id,
      cardText(a, state, result),
      cardMeta(a, state, result),
    );
    if (m) svc.hub.broadcast(makeEvent('message.updated', { message: m }, a.table_id));
  }
  function requestApproval(
    tableId: string,
    ownerId: string,
    runId: string,
    kind: 'push' | 'deploy',
    branch: string | null,
  ): AiBrokerResult {
    const a = svc.brokerDb.createApproval({
      table_id: tableId,
      kind,
      owner_id: ownerId,
      run_id: runId,
      branch,
    });
    const m = postSystem(svc, tableId, cardText(a, 'pending'), cardMeta(a, 'pending'));
    svc.brokerDb.setApprovalMessage(a.id, m.id);
    return {
      status: 'pending',
      message: `Asked ${userName(ownerId)} to approve this in the chat. You'll see the result there; don't wait for it.`,
    };
  }

  /** ADR 0059: tell the AI that asked, with a turn. Called after the card shows the outcome. */
  function reportToAi(a: ApprovalRow, outcome: string): void {
    if (!a.run_id) return;
    const what = a.kind === 'push' ? `push ${a.branch}` : 'deploy';
    svc.ai.onApprovalResult(
      a.run_id,
      `${aiName(a.owner_id, a.run_id)}'s request to ${what} ${outcome}`,
    );
  }

  /** A push ended: show the deploy cards that were waiting for it, or drop them. */
  function afterPush(push: ApprovalRow, ok: boolean): void {
    const tableId = push.table_id;
    const agentOf = (a: ApprovalRow) => (a.run_id ? svc.runs.get(a.run_id)?.agent_id : undefined);
    for (const q of svc.brokerDb.queuedFor(tableId)) {
      if (ok) {
        if (!svc.brokerDb.transition(q.id, 'queued', 'pending')) continue;
        const m = postSystem(svc, tableId, cardText(q, 'pending'), cardMeta(q, 'pending'));
        svc.brokerDb.setApprovalMessage(q.id, m.id);
      } else if (svc.brokerDb.transition(q.id, 'queued', 'declined')) {
        postSystem(
          svc,
          tableId,
          `Dropped ${aiName(q.owner_id, q.run_id)}'s deploy request: the push didn't go through.`,
        );
        // The push's own report covers the AI that asked for both.
        if (agentOf(q) !== agentOf(push))
          reportToAi(q, "was dropped: the push it was waiting for didn't go through.");
      }
    }
  }

  // ---- deploy ----
  const NOT_SET_UP = 'This table has no deploy set up. The host can add one in Table settings.';
  const deployConfigured = (tableId: string) =>
    svc.tables.get(tableId)?.deploy_mode === 'script' || !!svc.brokerDb.deployHook(tableId);

  /**
   * ADR 0040: run the table's deploy script in the workspace, on the latest commit of its default
   * branch (never the live folder, so half-done edits don't ship). The result follows in the chat.
   */
  async function runDeployScript(
    tableId: string,
    userId: string,
    approvalId?: string,
  ): Promise<string> {
    const table = svc.tables.get(tableId)!;
    const branch = defaultBranch(tableId);
    const script = table.deploy_script ?? '.junto/deploy.sh';
    const g = tableGit(await guardedRoot(svc, tableId));
    const sha = (
      await g.run(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`])
    ).stdout.trim();
    if (!/^[0-9a-f]{40,64}$/.test(sha)) throw badRequest(`There's no ${branch} branch to deploy.`);
    if ((await g.run(['cat-file', '-e', `${sha}:${script}`])).code !== 0) {
      throw badRequest(
        `${script} isn't in ${branch} (${sha.slice(0, 7)}). Commit it to ${branch} first.`,
      );
    }
    const detail = `${branch} @ ${sha.slice(0, 7)}`;
    const started = await svc.setup.request(table, 'deploy', userId, {
      commit: sha,
      branch,
      script,
      detail,
    });
    if (approvalId) svc.brokerDb.linkSetupRun(approvalId, started.id);
    return `Deploy script started on ${detail}: the result follows in the chat.`;
  }

  async function runDeploy(tableId: string, userId: string, approvalId?: string): Promise<string> {
    if (svc.tables.get(tableId)?.deploy_mode === 'script')
      return runDeployScript(tableId, userId, approvalId);
    const hook = svc.brokerDb.deployHook(tableId);
    if (!hook) throw badRequest(NOT_SET_UP);
    const url = decrypt(await key(), hook.url_enc);
    let status: number;
    try {
      status = await svc.deployPost(url, hook.insecure === 1);
    } catch (e) {
      throw new HttpError(
        502,
        `Deploy hook unreachable (${e instanceof Error ? e.message : 'error'}).`,
      );
    }
    if (status < 200 || status >= 300)
      throw new HttpError(502, `Deploy hook answered HTTP ${status}.`);
    return `Deploy triggered (HTTP ${status}).`;
  }

  return {
    /** `junto git fetch|pull|push [<branch>]` from the AI. */
    async aiGit(ownerId: string, req: AiGitRequest): Promise<AiBrokerResult> {
      const { run, table } = currentTable(ownerId, req.runId);
      const panel = gitPanel(await guardedRoot(svc, table.id));
      if (req.op === 'push') {
        const branch = req.branch ?? (await panel.currentBranch());
        if (branch === defaultBranch(table.id)) {
          return requestApproval(table.id, ownerId, run.id, 'push', branch);
        }
        const { url, creds } = await network(ownerId, table.id);
        const message = await withReconnect(ownerId, () => panel.pushBranch(url, creds, branch));
        changed(table.id);
        postSystem(
          svc,
          table.id,
          `${aiName(ownerId, run.id)} pushed ${branch} (as ${userName(ownerId)}).`,
        );
        return { status: 'done', message };
      }
      if (req.branch) throw badRequest('Only push takes a branch.');
      const { url, creds } = await network(ownerId, table.id);
      const message = await withReconnect(ownerId, () => panel[req.op](url, creds));
      changed(table.id);
      if (req.op === 'pull')
        postSystem(svc, table.id, `${aiName(ownerId, run.id)} pulled: ${message}`);
      return { status: 'done', message };
    },

    /** `junto git pr` from the AI: opens at once, since nothing lands until a human merges (ADR 0055). */
    async aiPullRequest(ownerId: string, req: AiPullRequest): Promise<AiBrokerResult> {
      const { run, table } = currentTable(ownerId, req.runId);
      const base = defaultBranch(table.id);
      if (req.branch === base) {
        throw badRequest(`A pull request goes from another branch into ${base}.`);
      }
      const { creds, repo } = await network(ownerId, table.id);
      const pr = await withReconnect(ownerId, () =>
        svc.github.createPullRequest(creds.token, repo, {
          head: req.branch,
          base,
          title: req.title,
          body: req.body,
        }),
      );
      postSystem(
        svc,
        table.id,
        `${aiName(ownerId, run.id)} opened pull request #${pr.number} from ${req.branch} into ${base} (as ${userName(ownerId)}): ${pr.url}`,
      );
      return { status: 'done', message: `Opened pull request #${pr.number}: ${pr.url}` };
    },

    /** `junto git pr-edit`: without a title it only shows the text, so the AI can edit rather than overwrite. */
    async aiPullRequestEdit(ownerId: string, req: AiPullRequestEdit): Promise<AiBrokerResult> {
      const { run, table } = currentTable(ownerId, req.runId);
      const { creds, repo } = await network(ownerId, table.id);
      const { title, body } = req;
      if (title === undefined) {
        const pr = await withReconnect(ownerId, () =>
          svc.github.getPullRequest(creds.token, repo, req.number),
        );
        return {
          status: 'done',
          message: `Pull request #${pr.number}: ${pr.url}\nTitle: ${pr.title}\n\n${pr.body || '(no description)'}\n\nTo change it: junto git pr-edit ${pr.number} '<title>' '<body>' (leave out the body to keep it).`,
        };
      }
      const pr = await withReconnect(ownerId, () =>
        svc.github.editPullRequest(creds.token, repo, req.number, {
          title,
          ...(body !== undefined ? { body } : {}),
        }),
      );
      postSystem(
        svc,
        table.id,
        `${aiName(ownerId, run.id)} edited pull request #${pr.number} (as ${userName(ownerId)}): ${pr.url}`,
      );
      return { status: 'done', message: `Edited pull request #${pr.number}: ${pr.url}` };
    },

    /** `junto deploy` from the AI: always an approval card. */
    aiDeploy(ownerId: string, runId?: string): AiBrokerResult {
      const { run, table } = currentTable(ownerId, runId);
      if (!deployConfigured(table.id)) throw badRequest(NOT_SET_UP);
      // Deploying before the push lands would redeploy the old code: hold the card until it succeeds.
      if (svc.brokerDb.activePushFor(table.id)) {
        svc.brokerDb.createApproval(
          { table_id: table.id, kind: 'deploy', owner_id: ownerId, run_id: run.id, branch: null },
          'queued',
        );
        return {
          status: 'pending',
          message: `Queued: the deploy card appears once the push is approved and succeeds (dropped if it doesn't).`,
        };
      }
      return requestApproval(table.id, ownerId, run.id, 'deploy', null);
    },

    /** `/deploy` from a human: runs now. */
    async humanDeploy(userId: string, tableId: string): Promise<string> {
      const message = await runDeploy(tableId, userId);
      postSystem(svc, tableId, `${userName(userId)} redeployed. ${message}`);
      return message;
    },

    /** The owner approves or declines a card. */
    async decide(userId: string, approvalId: string, approve: boolean): Promise<void> {
      const a = svc.brokerDb.approval(approvalId);
      if (!a) throw notFound('approval not found');
      if (a.owner_id !== userId) {
        throw new HttpError(
          403,
          `Only ${userName(a.owner_id)} can decide on ${aiName(a.owner_id, a.run_id)}'s request.`,
        );
      }
      if (!svc.brokerDb.transition(a.id, 'pending', approve ? 'running' : 'declined')) {
        throw new HttpError(409, 'Already decided.');
      }
      if (!approve) {
        updateCard(a, 'declined');
        if (a.kind === 'push') afterPush(a, false);
        reportToAi(a, `was declined by ${userName(a.owner_id)}.`);
        return;
      }
      updateCard(a, 'running');
      try {
        let result: string;
        if (a.kind === 'push') {
          const panel = gitPanel(await guardedRoot(svc, a.table_id));
          const { url, creds } = await network(userId, a.table_id);
          result = await withReconnect(userId, () => panel.pushBranch(url, creds, a.branch!));
          changed(a.table_id);
        } else {
          result = await runDeploy(a.table_id, userId, a.id);
        }
        svc.brokerDb.transition(a.id, 'running', 'done');
        updateCard(a, 'done', result);
        if (a.kind === 'push') afterPush(a, true);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        svc.brokerDb.transition(a.id, 'running', 'failed');
        updateCard(a, 'failed', msg);
        if (a.kind === 'push') afterPush(a, false);
        reportToAi(a, `was approved but failed: ${msg.slice(0, 500)}`);
      }
    },

    onScriptDeployEnded(setupRunId: string, ok: boolean, exitCode: number | null): void {
      const a = svc.brokerDb.takeSetupRun(setupRunId);
      if (!a || ok) return;
      // The script's output is untrusted workspace text: point at the log instead of quoting it.
      reportToAi(
        a,
        `was approved, but the deploy script failed${exitCode === null ? '' : ` (exit ${exitCode})`}. Log: /workspace/.junto-runtime/setup/runs/${setupRunId}/output.log`,
      );
    },

    async deployStatus(tableId: string, withUrl: boolean): Promise<DeployStatus> {
      const h = svc.brokerDb.deployHook(tableId);
      const t = svc.tables.get(tableId);
      const status: DeployStatus = {
        configured: deployConfigured(tableId),
        mode: t?.deploy_mode ?? 'hook',
        script: t?.deploy_script ?? '.junto/deploy.sh',
        hookSet: !!h,
        insecure: h?.insecure === 1,
      };
      if (withUrl) status.url = h ? decrypt(await key(), h.url_enc) : null;
      return status;
    },
    async setDeployHook(tableId: string, url: string, insecure: boolean, userId: string) {
      svc.brokerDb.setDeployHook(tableId, encrypt(await key(), url), insecure, userId);
    },
    removeDeployHook: (tableId: string) => svc.brokerDb.removeDeployHook(tableId),
    setDeployMode: (tableId, mode, script) => svc.tables.setDeploy(tableId, mode, script),
  };
}
