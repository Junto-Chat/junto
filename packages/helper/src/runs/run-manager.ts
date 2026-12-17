import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import {
  LIMITS,
  MODEL_REQUIRED_PROVIDERS,
  PROVIDER_LABELS,
  type AgentProvider,
  type HelperToServer,
  type RunContext,
  type ServerToHelper,
} from '@junto/shared';
import { remoteCommand } from '../claude/guard';
import { blockedReason, clipOutput } from '../claude/stream-parser';
import { agentEnv } from '../keys';
import { providerFor, type Provider } from '../providers';
import type { AgentEvent, Launch, ResultEvent } from '../providers/types';
import { buildTurnPrompt } from '../context/build-turn';
import { applyCardFixes, brokenCards, cardFixPrompt } from './card-check';
import { HANDOFF_PROMPT } from '../prompts/handoff';
import { promptHash, renderSystemPrompt, withCharacter } from '../prompts/system';

/** ADR 0050: the message that started the turn, as plain text (what a generator AI makes a file from). */
export function requestText(ctx: RunContext): string {
  return ctx.trigger.body
    .replace(/<@(user|ai):[0-9A-HJKMNP-TV-Z]{26}>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

type Requested = Extract<ServerToHelper, { type: 'ai.run.requested' }>['payload'];

export type RunManagerDeps = {
  claudePath: string;
  /** ADR 0045: the command for each other coding agent, if not its default (e.g. `gemini`). */
  commands?: Partial<Record<AgentProvider, string>>;
  scratchRoot: string;
  hookCommand: string[];
  model?: string;
  fetchContext: (runId: string) => Promise<RunContext>;
  send: (e: HelperToServer) => void;
  log?: (msg: string) => void;
  /** Kill timing (tests shorten it). */
  killGraceMs?: number;
  /** How many tables run at once (ADR 0032). Default 1. */
  maxParallel?: number;
  /** Upload a file the agent made, as the owner (ADR 0050): its attachment id. */
  upload?: (tableId: string, name: string, bytes: Buffer) => Promise<{ id: string }>;
};

type RunState = { runId: string; child?: ChildProcess; cancelled: boolean; provider: Provider };

const SECRETISH =
  /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-ant-[A-Za-z0-9_-]{20,})\b/g;
const scrub = (s: string) => s.replace(SECRETISH, '[redacted]');

/**
 * Claude Code runs (PLAN step 6.13): context → prompts → claude → events. Up to `maxParallel` at once,
 * one per table (the server only sends one per table; ADR 0032).
 */
export class RunManager {
  private readonly runs = new Map<string, RunState>();

  constructor(private readonly d: RunManagerDeps) {}

  /** The runs this helper is running right now (sent in its hello, ADR 0036). */
  get activeRunIds(): string[] {
    return [...this.runs.keys()];
  }

  get busy(): boolean {
    return this.runs.size >= (this.d.maxParallel ?? 1);
  }

  private ev = <T extends HelperToServer['type']>(
    type: T,
    payload: Extract<HelperToServer, { type: T }>['payload'],
  ) => this.d.send({ type, payload, ts: Date.now() } as HelperToServer);

  handle(e: ServerToHelper): void {
    if (e.type === 'ai.run.requested') void this.start(e.payload);
    else if (e.type === 'ai.run.cancel') this.cancel(e.payload.runId);
  }

  cancel(runId: string): void {
    const c = this.runs.get(runId);
    // Not running here (e.g. this helper restarted): say so, or the server waits for an answer forever.
    if (!c) {
      this.ev('ai.run.failed', { runId, error: 'cancelled' });
      return;
    }
    c.cancelled = true;
    const child = c.child;
    if (!child?.pid) return;
    // The child has its own process group: kill it and everything it started (ssh included).
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
    setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // already gone
      }
    }, this.d.killGraceMs ?? 5000).unref();
  }

  /**
   * Claude Code keys sessions by working folder (ADR 0013): one per table, and per agent (ADR 0045). An
   * owner's first agent keeps the folder it always had, so its sessions carry on.
   */
  private modelOptions(req: Requested) {
    return {
      // config.json's model is a Claude Code one: other agents use their own default.
      model: req.model ?? (!req.provider || req.provider === 'claude' ? this.d.model : undefined),
      effort: req.effort,
      auth: req.auth,
    };
  }

  /** The command for a provider: config.json's, or its default (Claude keeps claudePath). */
  private commandFor(p: Provider, l?: Launch): string {
    if (l?.command) return l.command;
    return p.id === 'claude'
      ? this.d.claudePath
      : (this.d.commands?.[p.commandId ?? p.id] ?? p.defaultCommand);
  }

  /** ADR 0050: the agent's environment, with or without API keys for its auth choice. */
  private envFor(req: Requested, l: Launch, cwd: string): NodeJS.ProcessEnv {
    const { env } = agentEnv(process.env, req.provider ?? 'claude', req.auth);
    return { ...env, ...l.env, PWD: cwd, JUNTO_RUN_ID: req.runId };
  }

  /** The launch for a turn, with its instruction and config files written into the scratch folder. */
  private async launch(state: RunState, o: Parameters<Provider['launch']>[0]): Promise<Launch> {
    await mkdir(o.cwd, { recursive: true, mode: 0o700 });
    const l = state.provider.launchAsync
      ? await state.provider.launchAsync(o)
      : state.provider.launch(o);
    for (const [name, text] of Object.entries(l.files ?? {})) {
      const file = path.join(o.cwd, name);
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, text, { mode: 0o600 });
    }
    for (const [name, target] of Object.entries(l.links ?? {})) {
      const file = path.join(o.cwd, name);
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await rm(file, { force: true });
      // Only what exists (e.g. no config.toml is fine).
      if (await stat(target).catch(() => null)) await symlink(target, file);
    }
    return l;
  }

  private scratchDir(req: Requested, ctx: RunContext): string {
    const first = !req.agentId || req.agentId === ctx.owner.id;
    return path.join(
      this.d.scratchRoot,
      first ? ctx.table.slug : `${ctx.table.slug}--${req.agentId}`,
    );
  }

  async start(req: Requested): Promise<void> {
    if (this.busy || this.runs.has(req.runId)) {
      this.ev('ai.run.failed', { runId: req.runId, error: 'helper busy' });
      return;
    }
    // ADR 0045: the agent's coding agent, if this helper can run it.
    const provider = providerFor(req.provider);
    if (!provider) {
      this.ev('ai.run.failed', {
        runId: req.runId,
        error: `This helper can't run ${PROVIDER_LABELS[req.provider ?? 'claude']} yet. Switch the agent to Claude Code in Settings, or run junto update when support arrives.`,
      });
      return;
    }
    // ADR 0050: an AI set to use an API key that isn't saved here can't succeed: say how to fix it.
    const keyProblem = agentEnv(process.env, req.provider ?? 'claude', req.auth).problem;
    if (keyProblem) {
      this.ev('ai.run.failed', { runId: req.runId, error: keyProblem });
      return;
    }
    if (MODEL_REQUIRED_PROVIDERS.includes(req.provider ?? 'claude') && !req.model) {
      this.ev('ai.run.failed', {
        runId: req.runId,
        error: `Choose a model for this ${PROVIDER_LABELS[req.provider!]} AI in Settings → AIs.`,
      });
      return;
    }
    const state: RunState = { runId: req.runId, cancelled: false, provider };
    this.runs.set(req.runId, state);
    this.ev('ai.run.started', { runId: req.runId });
    try {
      const ctx = await this.d.fetchContext(req.runId);
      await this.runClaude(req, ctx, false, state);
    } catch (err) {
      this.ev('ai.run.failed', {
        runId: req.runId,
        error: scrub(err instanceof Error ? err.message : String(err)).slice(0, 4000),
      });
    } finally {
      this.runs.delete(req.runId);
    }
  }

  /**
   * Ask the current Claude session for a handoff summary (ADR 0035), the same request `/compress` makes. Shown
   * as one activity entry; returns null if it fails.
   */
  private async summarise(
    req: Requested,
    ctx: RunContext,
    systemPrompt: string,
    state: RunState,
  ): Promise<string | null> {
    const entry = { runId: req.runId, activityId: `refresh-${req.runId}`, kind: 'tool' as const };
    this.ev('ai.run.activity', {
      ...entry,
      summary: 'instructions updated: summarising the previous session',
      status: 'running',
    });
    const summary = await this.sideTurn(
      req,
      ctx,
      systemPrompt,
      state,
      ctx.session.claudeSessionId!,
      HANDOFF_PROMPT,
    );
    this.ev('ai.run.activity', {
      ...entry,
      summary: summary
        ? 'instructions updated: summarised the previous session, starting a fresh one'
        : 'instructions updated: could not summarise the previous session, starting a fresh one',
      status: summary ? 'done' : 'error',
    });
    return summary;
  }

  /**
   * A turn in an existing session whose output isn't streamed to the chat: its text, or null. Used for
   * the handoff summary (ADR 0035) and card fixes (ADR 0061).
   */
  private async sideTurn(
    req: Requested,
    ctx: RunContext,
    systemPrompt: string,
    state: RunState,
    sessionId: string,
    prompt: string,
  ): Promise<string | null> {
    const cwd = this.scratchDir(req, ctx);
    const l = await this.launch(state, {
      sessionId,
      resume: true,
      systemPrompt,
      alias: ctx.sshAlias,
      hookCommand: this.d.hookCommand,
      ...this.modelOptions(req),
      cwd,
      prompt,
    });
    const child = spawn(this.commandFor(state.provider, l), l.args, {
      cwd,
      detached: true,
      stdio: [l.stdin === '' ? 'ignore' : 'pipe', 'pipe', 'pipe'] as const,
      env: this.envFor(req, l, cwd),
    });
    state.child = child;
    child.stdin?.on('error', () => {});
    child.stdin?.end(l.stdin ?? prompt);
    child.stderr!.resume();
    const texts: string[] = [];
    let final: string | null = null;
    const rl = createInterface({ input: child.stdout! });
    const parse = state.provider.createParser();
    rl.on('line', (line) => {
      for (const e of parse.line(line)) {
        if (e.type === 'text') texts.push(e.text);
        if (e.type === 'result' && !e.isError) final = e.result ?? null;
      }
    });
    await new Promise<void>((resolve) => {
      child.on('close', () => resolve());
      child.on('error', () => resolve());
    });
    return (texts.join('\n\n').trim() || final || '').trim() || null;
  }

  /**
   * ADR 0061: the reply's cards are checked before it is posted. A broken one gets one fix turn that
   * returns only the card, swapped into the reply; if that fails too the reply goes out as it was.
   */
  private async checkCards(
    req: Requested,
    ctx: RunContext,
    systemPrompt: string,
    state: RunState,
    sessionId: string,
    text: string,
  ): Promise<string> {
    const broken = brokenCards(text);
    if (broken.length === 0) return text;
    const entry = { runId: req.runId, activityId: `cards-${req.runId}`, kind: 'tool' as const };
    const why = broken
      .flatMap((b) => b.errors)
      .join('; ')
      .slice(0, 300);
    this.ev('ai.run.activity', {
      ...entry,
      summary: `card check: ${why}. Asking for a fixed card`,
      status: 'running',
    });
    const reply = await this.sideTurn(
      req,
      ctx,
      systemPrompt,
      state,
      sessionId,
      cardFixPrompt(broken),
    );
    const fixed = reply && !state.cancelled ? applyCardFixes(text, broken, reply) : null;
    const left = fixed ? brokenCards(fixed).length : broken.length;
    this.ev('ai.run.activity', {
      ...entry,
      summary:
        left === 0
          ? `card check: fixed (${why})`
          : `card check: couldn't fix every card, posting as is (${why})`,
      status: left === 0 ? 'done' : 'error',
    });
    return fixed ?? text;
  }

  /** ADR 0050: upload the files the agent made this turn (Codex's images), to attach to its reply. */
  private async uploadMade(
    req: Requested,
    ctx: RunContext,
    state: RunState,
    cwd: string,
    sinceMs: number,
  ): Promise<string[]> {
    if (!state.provider.madeFiles || !this.d.upload) return [];
    const files = await state.provider.madeFiles(cwd, sinceMs).catch(() => []);
    const ids: string[] = [];
    for (const file of files.slice(-MAX_MADE_FILES)) {
      const name = path.basename(file);
      try {
        const bytes = await readFile(file);
        if (bytes.length === 0 || bytes.length > LIMITS.uploadBytes) continue;
        ids.push((await this.d.upload(ctx.table.id, name, bytes)).id);
      } catch (e) {
        this.d.log?.(`couldn't upload ${name}: ${(e as Error).message}`);
        this.ev('ai.run.activity', {
          runId: req.runId,
          activityId: `upload-${name}`,
          kind: 'tool',
          summary: `couldn't attach ${name}`.slice(0, 2000),
          status: 'error',
        });
      }
    }
    return ids;
  }

  private async runClaude(
    req: Requested,
    ctx: RunContext,
    isRetry: boolean,
    state: RunState,
    /** Set when this is the fresh session that replaces one started with older instructions (ADR 0035). */
    refreshSummary?: string,
  ): Promise<void> {
    // ADR 0043: the owner's character notes follow the rules, and are part of the fingerprint.
    const hash = promptHash(ctx.owner.character);
    const systemPrompt = withCharacter(
      renderSystemPrompt({
        AI_NAME: ctx.owner.aiName,
        OWNER_NAME: ctx.owner.displayName,
        TABLE_NAME: ctx.table.name,
        ROOM_NAME: ctx.roomName,
        SSH_ALIAS: ctx.sshAlias,
        REPO_PATH: ctx.table.repoPath,
        OWNER_SLUG: ctx.owner.slug,
        OWNER_NOREPLY: `${ctx.owner.gitUser ?? ctx.owner.slug}@users.noreply.github.com`,
      }),
      ctx.owner.displayName,
      ctx.owner.character,
    );
    const handoff = req.mode === 'handoff';
    if (handoff && !ctx.session.claudeSessionId) throw new Error('No session to hand off.');
    // ADR 0035: the session started with different instructions (or before they were fingerprinted):
    // ask it for a handoff summary, then continue in a fresh session that has the current ones. A server
    // that doesn't report fingerprints (promptHash absent) never triggers this.
    if (
      !isRetry &&
      refreshSummary === undefined &&
      !handoff &&
      !ctx.chatOnly &&
      ctx.session.claudeSessionId &&
      ctx.session.promptHash !== undefined &&
      ctx.session.promptHash !== hash
    ) {
      const summary = await this.summarise(req, ctx, systemPrompt, state);
      if (state.cancelled) {
        this.ev('ai.run.failed', { runId: req.runId, error: 'cancelled' });
        return;
      }
      await this.runClaude(
        req,
        ctx,
        false,
        state,
        summary ?? '(The previous session could not be summarised.)',
      );
      return;
    }
    const modelOptions = this.modelOptions(req);
    const threadKey = (id: string) =>
      createHash('sha256')
        .update(
          JSON.stringify([id, state.provider.id, modelOptions, systemPrompt, ctx.projectDocs]),
        )
        .digest('hex');
    const previousThread = ctx.session.claudeSessionId;
    const resume =
      !!previousThread &&
      !isRetry &&
      refreshSummary === undefined &&
      (!ctx.chatOnly || (!handoff && ctx.session.resumableThreadKey === threadKey(previousThread)));
    // Current servers supply chat for fresh turns and handoffs. Older servers need provider history.
    let turn = handoff
      ? ctx.chatOnly
        ? `${HANDOFF_PROMPT}\nUse only the chat and handoff below.\n\n${buildTurnPrompt(ctx, { handoffOnly: true })}`
        : HANDOFF_PROMPT
      : buildTurnPrompt(ctx, { freshSession: !resume });
    const sessionId = resume ? previousThread : randomUUID();
    if (isRetry)
      turn = `(Your previous session wasn't found on this laptop, so this is a fresh session.)\n\n${turn}`;
    if (refreshSummary !== undefined)
      turn = `[Handoff from your previous session: your instructions were updated, so this is a fresh session]\n${refreshSummary.trim()}\n\n${turn}`;

    // Stable per table: Claude Code keys sessions by working directory (ADR 0013).
    const cwd = this.scratchDir(req, ctx);
    // Cancelled while we were fetching the context: don't start the agent at all.
    if (state.cancelled) {
      this.ev('ai.run.failed', { runId: req.runId, error: 'cancelled' });
      return;
    }
    const launch = await this.launch(state, {
      sessionId,
      resume,
      systemPrompt,
      alias: ctx.sshAlias,
      hookCommand: this.d.hookCommand,
      ...modelOptions,
      cwd,
      prompt: turn,
      request: handoff ? undefined : requestText(ctx),
    });
    const startedAt = Date.now() - 1000;
    const child = spawn(this.commandFor(state.provider, launch), launch.args, {
      cwd,
      detached: true,
      // A provider that takes the turn as an argument gets no stdin at all (opencode reads a pipe as an
      // extra, empty message; /dev/null it ignores).
      stdio: [launch.stdin === '' ? 'ignore' : 'pipe', 'pipe', 'pipe'] as const,
      // `junto git` / `junto deploy` run by this turn tell the server which turn is asking (ADR 0032).
      // PWD too: opencode takes its project folder from it, not from the working directory.
      env: this.envFor(req, launch, cwd),
    });
    state.child = child;
    child.stdin?.on('error', () => {});
    child.stdin?.end(launch.stdin ?? turn);

    let stderr = '';
    // Set from the stderr callback below.
    const failure: { fatal: string | null } = { fatal: null };
    child.stderr!.on('data', (d: Buffer) => {
      const chunk = d.toString('utf8');
      stderr = (stderr + chunk).slice(-8192);
      // A provider error that retrying won't fix: stop the agent and say why (ADR 0045).
      for (const line of chunk.split('\n')) {
        const why = !failure.fatal && state.provider.fatalStderr?.(line);
        if (why) {
          failure.fatal = why;
          stop(child);
        }
        for (const e of state.provider.stderrEvents?.(line) ?? []) handle(e);
      }
    });
    const texts: string[] = [];
    let result: ResultEvent | undefined;
    const parse = state.provider.createParser();
    let claudeSessionId = sessionId;
    const commands = new Map<string, string>();

    const rl = createInterface({ input: child.stdout! });
    const linesDone = new Promise<void>((r) => rl.once('close', () => r()));
    const handle = (e: AgentEvent): void => {
      switch (e.type) {
        case 'init':
          claudeSessionId = e.sessionId;
          // A bounded handoff has its own thread. Keep the archived session's turn thread intact.
          if (handoff && ctx.chatOnly) break;
          this.ev('session.updated', {
            sessionId: req.sessionId,
            claudeSessionId: e.sessionId,
            lastSeenMessageId: null,
            lastSeenSnapshotId: null,
            promptHash: hash,
            ...(refreshSummary !== undefined ? { refreshed: true } : {}),
          });
          break;
        case 'delta':
          this.ev('ai.run.delta', { runId: req.runId, textChunk: e.text });
          break;
        case 'text':
          texts.push(e.text);
          break;
        case 'tool_start': {
          const command = typeof e.input.command === 'string' ? e.input.command : '';
          const inner = command ? remoteCommand(command, ctx.sshAlias) : null;
          const summary =
            inner !== null
              ? `ran: ${inner.split('\n')[0]!.slice(0, 200)}`
              : e.name === 'Bash'
                ? `tried: ${command.split('\n')[0]!.slice(0, 200)}`
                : `tool: ${e.name}`;
          commands.set(e.id, summary);
          this.ev('ai.run.activity', {
            runId: req.runId,
            activityId: e.id,
            kind: e.name === 'Bash' ? 'command' : 'tool',
            summary,
            output: command || undefined,
            status: 'running',
          });
          break;
        }
        case 'tool_result': {
          const blocked = blockedReason(e.output);
          const summary = commands.get(e.id) ?? 'tool';
          this.ev('ai.run.activity', {
            runId: req.runId,
            activityId: e.id,
            kind: 'command',
            summary: blocked
              ? `${summary.replace(/^(ran|tried): /, '')} — ${blocked.slice(0, 300)}`
              : summary,
            output: clipOutput(scrub(e.output)),
            status: blocked ? 'blocked' : e.isError ? 'error' : 'done',
          });
          break;
        }
        case 'result':
          result = e;
          // opencode keeps retrying after a fatal error: stop it once it has said so.
          if (e.isError && state.provider.stopAfterResult) stop(child);
          break;
      }
    };
    rl.on('line', (line) => {
      for (const e of parse.line(line)) handle(e);
    });

    const code = await new Promise<number>((resolve) => {
      child.on('close', (c) => resolve(c ?? -1));
      child.on('error', (err) => {
        stderr += `\n${err.message}`;
        resolve(-1);
      });
    });
    await linesDone;
    // Formats with no result event say how it ended once the output is over.
    for (const e of parse.end()) handle(e);

    if (state.cancelled) {
      this.ev('ai.run.failed', { runId: req.runId, error: 'cancelled' });
      return;
    }
    // A session that isn't on this laptop (other machine, cleared ~/.claude): retry once fresh.
    if (resume && !handoff && state.provider.sessionMissing(stderr, result)) {
      this.d.log?.(`session ${sessionId} not found; starting a new one`);
      this.ev('ai.run.activity', {
        runId: req.runId,
        activityId: `resume-${req.runId}`,
        kind: 'tool',
        summary: 'previous session not found on this laptop: started a new one',
        status: 'done',
      });
      await this.runClaude(req, ctx, true, state);
      return;
    }
    if (!failure.fatal && result && !result.isError) {
      const completedSession = result.sessionId ?? claudeSessionId;
      const contextTokens =
        result.contextTokens ??
        (await state.provider.readContextTokens?.(cwd, completedSession).catch(() => undefined));
      const measured =
        contextTokens !== undefined && Number.isSafeInteger(contextTokens) && contextTokens > 0;
      const reply = handoff
        ? texts.at(-1)?.trim() || result.result || ''
        : await this.checkCards(
            req,
            ctx,
            systemPrompt,
            state,
            completedSession,
            texts.at(-1)?.trim() || result.result || '',
          );
      const attachmentIds = await this.uploadMade(req, ctx, state, cwd, startedAt);
      if (state.cancelled) {
        this.ev('ai.run.failed', { runId: req.runId, error: 'cancelled' });
        return;
      }
      this.ev('ai.run.completed', {
        ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
        runId: req.runId,
        // The final reply is the agent's last stretch of text: the earlier ones were already posted as
        // their own messages, in order (ADR 0046).
        text: reply,
        claudeSessionId: completedSession,
        usage: {
          ...(result.costUsd !== undefined ? { costUsd: result.costUsd } : {}),
          ...(result.numTurns !== undefined ? { numTurns: result.numTurns } : {}),
          ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
          ...(result.inputTokens !== undefined ? { inputTokens: result.inputTokens } : {}),
          ...(result.outputTokens !== undefined ? { outputTokens: result.outputTokens } : {}),
          ...(result.cacheReadTokens !== undefined
            ? { cacheReadTokens: result.cacheReadTokens }
            : {}),
          ...(result.cacheWriteTokens !== undefined
            ? { cacheWriteTokens: result.cacheWriteTokens }
            : {}),
          ...(measured ? { contextTokens } : {}),
          ...(measured && ctx.chatOnly && !handoff
            ? { threadKey: threadKey(completedSession) }
            : {}),
        },
      });
      return;
    }
    const why = failure.fatal
      ? `${state.provider.label}: ${failure.fatal}`
      : result
        ? // Claude marks a usage-limit stop as "success" with is_error: just say why.
          result.result && result.subtype === 'success'
          ? `${state.provider.label}: ${result.result}`
          : `${state.provider.label} reported an error (${result.subtype})${result.result ? `: ${result.result}` : ''}`
        : `${state.provider.label} exited with code ${code}`;
    this.ev('ai.run.failed', {
      runId: req.runId,
      error: scrub(`${why}\n${stderr.slice(-2048)}`)
        .trim()
        .slice(0, 4000),
    });
  }
}

const MAX_MADE_FILES = LIMITS.attachmentsPerMessage;

/** End an agent and everything it started (its own process group). */
function stop(child: ChildProcess): void {
  try {
    process.kill(-child.pid!, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
}
