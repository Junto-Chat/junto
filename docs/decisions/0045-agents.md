# 0045 — Several AI agents per person

**Status:** Accepted (2026-11-26, from Sam). Phase 1a: agents, Claude Code only. Phases 1b–1d add providers.

## Context
Everyone had exactly one AI, and it was always Claude Code. People want several (a reviewer and a builder,
say) and, next, other coding agents (Codex, Gemini CLI, opencode).

## Decision
1. **An `agents` table** (owner, name, avatar, provider, character). Up to 5 per person. Everyone's existing AI
   became their first agent **with the user's id**, so every `<@ai:id>` mention, run, session and opt-in stayed
   valid. The users table keeps the first agent's name, avatar and character too, mirrored both ways.
2. **Per agent:** AI mentions name agents; runs (`ai_runs.agent_id`), sessions (one active per table and agent),
   AI messages (`messages.ai_agent_id`), statuses (`ai.status` carries `agentId`) and conversation opt-ins
   (`table_collab_agents`). A run's `owner_id` is still the person whose helper runs it.
3. **Your main agent per table** (`table_members.main_agent_id`, default your first): it answers your untagged
   messages and untagged whispers, plus card presses and `/new`. `/compress` applies to all your active sessions here. Table settings → AI replies →
   "Your AI here". Tagging your own active AIs in a whisper runs those agents privately.
4. **Permissions don't change:** only you run your agents; someone else's agent runs only in a conversation it
   opted in to. Characters stay private (`/api/me/agents`); `/api/agents` lists names, avatars and providers.
5. **Helper:** the run request carries `agentId`, `provider` and any model and effort overrides. Each agent gets
   its own scratch folder (Claude Code keys sessions by folder); the first agent keeps the old one. A provider this helper can't run
   yet fails the turn with a clear message.
6. **UI:** Settings → Profile → "Your AIs" lists the default AI and any additional AIs below the display
   name. Each AI can use its laptop’s default model or override the model and its supported reasoning effort.
   The people list, @ suggestions, the conversation roster and the sidebar activity show each agent.

7. **Phase 1b, providers:** the helper runs agents through a `Provider` interface (`packages/helper/src/providers`:
   launch argv and files, event parser, version and sign-in check, "session missing"). Claude Code is the only
   one registered; Gemini CLI and opencode come next. The helper's hello reports each provider's status, and
   Settings warns when an AI's coding agent isn't available on your laptop. `~/.junto/config.json`
   `commands` names a provider's command if it isn't on PATH under its usual name.

8. **Phase 1c, Gemini CLI (beta, from 0.71):** `gemini --prompt <turn> -o stream-json --session-id|--resume
   <id> --admin-policy <file> --skip-trust`. Our instructions go in the scratch folder's `GEMINI.md`. The
   boundary is the **admin-tier policy**: every tool denied except shell commands starting with
   `ssh <alias> ` / `junto git ` / `junto deploy`, and with no redirection or command substitution, so nothing
   is expanded, read or written on the laptop (scripts go inside the single quotes; `GEMINI.md` says how).
   Our guard also runs as a project BeforeTool hook, as an extra layer: Gemini trusts system-level hooks only
   from a root-owned folder, so it can't be the boundary. Checked against the real CLI (flags, policy,
   settings and the stream format, up to sign-in); not yet run signed in.
9. **Phase 1c, opencode (beta, from 1.19):** `opencode run --format json --agent junto <turn>` in the scratch
   folder, whose `opencode.json` defines the `junto` agent: every permission denied after opencode's defaults
   (the last match wins), bash allowed only for `ssh <alias> *` / `junto git *` / `junto deploy`, which leaves
   bash as its only tool; our instructions via `instructions: ["JUNTO.md"]`. The boundary is a plugin
   (`.opencode/plugin/junto-guard.js`) whose `tool.execute.before` runs our guard and fails closed. opencode
   makes its own session ids (learned from the output), streams no deltas (whole blocks), has no result event
   (the end of output is), reads `PWD` for its project folder, and retries fatal model errors silently, so
   the helper runs it with `--print-logs --log-level ERROR` and stops it on a usage limit or bad sign-in.
   Checked against the real 1.19.6 up to the model call (its free models were rate-limited here).
10. **Phase 1d, Codex (beta, from 0.172):** a signed-in test on Sam's laptop showed Codex's PreToolUse hook fires
    for shell commands with `tool_name: "Bash"` and `tool_input.command`, exactly like Claude Code, so our guard
    (unchanged, Claude's output format) is its boundary. Each agent gets its own `CODEX_HOME` in its scratch
    folder (our `hooks.json`, links to the person's `auth.json` and `config.toml`); `--dangerously-bypass-hook-trust`
    because the hook is ours. Like Claude it runs without Codex's sandbox (`danger-full-access`, approval
    `never`), which would get in the way of ssh's own files. `codex exec --json … -` / `codex exec resume <id> … -`
    with the turn on stdin and our instructions in `AGENTS.md`. Checked against the real 0.172 (new and resumed
    turns, up to sign-in), and on Sam's signed-in laptop: an allowed command ran, a blocked one never did.
    A blocked command produces no JSON item, only a log line (`Command blocked by PreToolUse hook: … Command:
    …`), which the helper reads from stderr so it still shows in the activity log.

## Consequences
The first agent can't be removed (rename or change it instead). Removed agents are archived, so old messages
keep their name. Needs `junto update` for per-agent scratch folders.
