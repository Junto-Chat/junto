import type { AgentAuth, AgentEffort, AgentProvider } from '@junto/shared';
import type { ClaudeEvent } from '../claude/stream-parser';

/**
 * ADR 0045 (Phase 1b): a coding agent the helper can run. Each provider turns a turn into a command line,
 * and its output into the same events (text deltas, finished text, tool calls and results, the result).
 */
export type AgentEvent = ClaudeEvent;
export type ResultEvent = Extract<AgentEvent, { type: 'result' }>;

/** One run's output parser: each line, then the end of output (for formats with no result event). */
export type Parser = { line(line: string): AgentEvent[]; end(): AgentEvent[] };

export type ProviderCheck = {
  ok: boolean;
  version: string | null;
  problem?: string;
  /** Models installed locally (Ollama). */
  models?: string[];
};

export type TurnOptions = {
  /** The session to start (a new id) or resume. */
  sessionId: string;
  resume: boolean;
  /** Our instructions (SPEC §6.1, plus the owner's character notes). */
  systemPrompt: string;
  /** The SSH alias of the room's workspace: the only thing the agent may run. */
  alias: string;
  /** How to call this helper again (Claude's PreToolUse hook). */
  hookCommand: string[];
  model?: string | undefined;
  effort?: AgentEffort | undefined;
  /** The run's own scratch folder (per table and agent). */
  cwd: string;
  /** The turn (SPEC §6.2). */
  prompt: string;
  /** ADR 0050: subscription sign-in or the saved API key (unset = environment as is). */
  auth?: AgentAuth | undefined;
  /**
   * Just the message that started the turn, mentions removed (generator AIs make a file from it). Unset
   * for a handoff.
   */
  request?: string | undefined;
};

export type Launch = {
  /** Run this instead of the provider's command (a generator AI runs this helper's `junto gen`). */
  command?: string;
  args: string[];
  /** Extra environment for the agent. */
  env?: Record<string, string>;
  /** Files to write into the scratch folder first (instructions, config). */
  files?: Record<string, string>;
  /** What to write on stdin (default: the prompt). */
  stdin?: string;
  /** Symlinks to make in the scratch folder (name → target), e.g. to the person's own sign-in. */
  links?: Record<string, string>;
};

export interface Provider {
  id: AgentProvider;
  /** "Claude Code", "Gemini CLI", … */
  label: string;
  /** The command when ~/.junto/config.json doesn't name one. */
  defaultCommand: string;
  /** Use another provider's configured command (DeepSeek, OpenRouter and Ollama run opencode). */
  commandId?: AgentProvider;
  /** The argv (the prompt goes on stdin). Must lock the agent to `ssh <alias>` (CLAUDE.md). */
  launch(o: TurnOptions): Launch;
  /** Used instead of `launch` when it needs to look something up first (OpenRouter: what the model does). */
  launchAsync?(o: TurnOptions): Promise<Launch>;
  /** A parser for one run's output, line by line (some formats need state). */
  createParser(): Parser;
  /** Read the latest request's context usage when it is only available in the CLI session record. */
  readContextTokens?(cwd: string, sessionId: string): Promise<number | undefined>;
  /** Stop the agent once it reports a result (opencode keeps retrying after a fatal error). */
  stopAfterResult?: boolean;
  /**
   * A stderr line that means the turn can't succeed (a usage limit, a bad sign-in): the reason, so the
   * helper stops the agent instead of waiting for retries that won't work.
   */
  fatalStderr?(line: string): string | null;
  /** Events only reported on stderr (Codex logs blocked commands there, not in its JSON). */
  stderrEvents?(line: string): AgentEvent[];
  /**
   * Files the agent made during the turn that belong in the chat (Codex's built-in image tool saves its
   * images in its own home, which the agent itself can't reach): absolute paths, oldest first.
   */
  madeFiles?(cwd: string, sinceMs: number): Promise<string[]>;
  /** Installed, new enough and signed in? */
  check(command: string): Promise<ProviderCheck>;
  /** A resumed session this laptop doesn't have: start fresh instead. */
  sessionMissing(stderr: string, result: ResultEvent | undefined): boolean;
}
