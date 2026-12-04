# Junto development guide

## Project
**Junto**: a bring-your-own-AI group chat for builders. `junto` is the name in code, packages, CLI, containers and tags.
A team shares a **Room** (one room server) with **Tables** inside it (each a conversation with its own repo, like
Slack channels; ADR 0027). People sit at tables and `@tag` their own AI. Each AI runs on its owner's laptop (Claude Code) and
works on ONE shared, live workspace reachable over Tailscale. The room server is TWO containers:
`junto-app` (locked down: chat, DB, GitHub tokens) and `junto-workspace` (the AIs' machine: full sudo, lean image).
They share only the `/workspace` volume.

**Read `docs/SPEC.md` before doing anything.** It is the source of truth.
**`docs/history/PLAN.md`** is the step-by-step build guide for v1 (M0 → M9). Follow its steps in order, and raise the
"Spec gaps" it lists (§4) before building the milestone they affect. If PLAN.md and SPEC.md disagree, SPEC.md wins.

## Current target: v1 ONLY
- Build the v1 milestones in order (SPEC §11: M0 → M9). Finish and verify one milestone before starting the next.
- Anything in SPEC §13 (non-goals) or §15 (v2/v3/later) is out of scope. Don't build it, stub it or
  "prepare" abstractions for it unless a milestone says so. If something seems to need it, stop and ask.
- If the spec is ambiguous or wrong, propose the change, then update `docs/SPEC.md` (and add a short ADR in
  `docs/decisions/`) once agreed. Don't silently diverge.

## Stack
- pnpm workspaces monorepo: `packages/shared`, `packages/server`, `packages/web`, `packages/helper`, plus `docker/`.
- Node 22, TypeScript strict everywhere.
- Server: Fastify, `ws`, `better-sqlite3` (numbered SQL migrations), `chokidar`, git via CLI.
- Web: React + Vite, Monaco editor/diff, Tailwind, Zustand, lucide icons. Use the design tokens (`bg-background`,
  `text-muted-foreground`, `bg-brand`, `text-success`, …) from `packages/web/src/index.css`, never raw palettes
  like `bg-neutral-900`, so light and dark both work (ADR 0026). Check phone width (< 768 px) for any layout change.
- `junto` CLI + helper daemon: TypeScript, compiled to a single self-contained binary per OS/arch, installed via
  `curl ... | sh` (SPEC F10.0). Runs Claude Code headless (`claude -p ... --output-format stream-json`).
- Protocol: every REST payload and WebSocket event is a Zod schema in `packages/shared`. Validate on both ends.
- Tests: Vitest. Add Playwright smoke tests from M3 onward if cheap.

## Commands (keep this section updated as scripts are added)
- `pnpm i` — install (pnpm 10, pinned in `package.json`; `npm i -g pnpm@10` if corepack is missing)
- `pnpm dev` — server (127.0.0.1:3000) and web (Vite, proxies `/api` + `/ws`) locally without Docker (dev-only fake identity, see below)
- `pnpm test` / `pnpm lint` / `pnpm typecheck` / `pnpm build`
- `pnpm format` / `pnpm format:check` — Prettier (CI runs the check)
- `pnpm vitest run packages/<name>` — tests for one package
- `pnpm e2e` — Playwright UI smoke tests (starts `pnpm dev` unless it's running; `PLAYWRIGHT_CHROMIUM=/usr/bin/chromium` to use a system browser; `JUNTO_E2E_IN_CONTAINER=1` inside a container, ADR 0006)
- Dev identities: copy `packages/server/.env.dev.example` to `.env.dev`; you're Sam by default, open `http://127.0.0.1:5173/api/dev/as/stef@example.com` in a second browser/private window to be Stef
- `pnpm --filter @junto/helper exec tsx src/cli.ts <args>` — run the `junto` CLI from source (`join <url>`, `helper run`, `hook pretooluse --alias <a>`); `JUNTO_HOME` overrides `~/.junto`
- `pnpm --filter @junto/helper build:bin` — single-file `junto` binaries (bun) + checksums in `packages/helper/dist/bin`; `… embed` regenerates `src/generated/assets.ts` (a test fails if stale)
- `junto key set|rm|list <anthropic|openai|google|openrouter|deepseek>` — API keys for AIs set to "API key" (`~/.junto/keys.json`, laptop only; ADR 0050)
- `packages/helper/test/fake-claude.mjs` — stand-in `claude` that replays a fixture (`FAKE_CLAUDE_FIXTURE=…`), for UI work without spending tokens
- `JUNTO_HOSTNAME=junto-<you> JUNTO_HOST_LOGIN=<your tailnet login> docker compose -f docker/compose.yaml up --build` — both room containers (app + workspace)
- `docker/workspace/escape-test.sh` — SPEC §9.4 escape test, run inside the workspace (see `docs/security-test-results.md`)
- `pnpm vitest run docker` — compose rules check, room env chain (ADR 0021), workspace script tests

## Non-negotiable rules
**Security (SPEC §9):**
- The two-container split is the main defence. Secrets and the chat DB live ONLY in `junto-app` (`/data`).
  Never mount `/data` into the workspace, never put the containers on a shared Docker network or namespace, and
  never give `tag:junto-ws` any tailnet grants. Only `group:junto` may reach the room's tags (`docker/test/tailnet-policy.test.ts`).
- `junto-app`: runs entirely as non-root `junto`, `cap_drop: ALL`, `no-new-privileges`, read-only root FS, no SSH.
  The server listens on 127.0.0.1 only and rejects any request without `Tailscale-User-Login`. The dev fake-identity
  flag must be impossible to enable in the production image.
- `junto-app` treats everything in `/workspace` as untrusted (the AIs control it). Never execute anything from it, and
  run app-side git with hooks disabled and dangerous repo config (fsmonitor, sshCommand, …) overridden.
- `junto-workspace`: root/sudo inside is intended. Docker default caps minus NET_RAW. Never add NET_ADMIN, SYS_ADMIN,
  SYS_PTRACE, devices, `--privileged`, the Docker socket, host bind mounts, host network or host pid.
- File APIs must prevent path traversal, including via symlinks the AIs create.
- Secrets (GitHub tokens, the encryption key, optional `TS_AUTHKEY`) never go in `/workspace`, `.git/config`, logs, chat, or AI prompts.
- AIs have no network git credentials in v1. Push/pull/fetch happen only from the git panel (in `junto-app`), as the clicking user.

**Onboarding (SPEC F10):** laptops install with one `curl | sh` line and need no Node.js. The bar is "zero copy-pasted keys". The only manual steps allowed are signing in to
Tailscale, signing in to Claude Code, approving GitHub device flow, the one-time tailnet admin step (policy paste, plus switching on MagicDNS and HTTPS certificates), and the host adding each new member to `group:junto` (ADR 0022).

**Architecture:**
- AIs run on their owner's laptop, never on the server. The helper restricts Claude Code to `ssh <room-alias>` commands.
- One source of truth for files: the shared `/workspace` volume. Don't add file syncing between machines.
- Keep the workspace image lean (Python+uv, Node, basics). Projects get everything else via `.junto/setup.sh` (SPEC F11).
- No Docker inside the workspace in v1: compose files are translated into setup scripts (SPEC F11). Never mount the host
  Docker socket or use privileged Docker-in-Docker, in any version. (Sysbox-based Docker is a later option, SPEC §15.)
- No overwrite protection or attribution in v1 (that's v2/v3). Last write wins.
- Each tag supplies bounded chat, recent workspace changes and the current request (SPEC §6).
- The appended system prompt in SPEC §6.1 is product behaviour. Change it only deliberately and keep it in one file
  (`packages/helper/src/prompts/system.ts`).

## How to work
- Small, reviewable commits per milestone step. Conventional-ish messages (`feat(server): ...`).
- Write tests for: protocol schemas, the path-traversal guard, the context builder (§6.2 formatting and truncation),
  snapshot/change-feed logic, and the stream-json parser.
- When a milestone is done, list what was verified and how, and tick it in `docs/history/progress.md`.
- Two hosts must work: **Linux (Sam)** and **macOS / Docker Desktop (Stef)**. Note OS differences in `docs/setup.md`.
- Items in SPEC marked ⚠ "verify in M1" (inbound tailnet ports in userspace mode, inotify across containers) must be
  resolved with real tests, with results recorded in `docs/decisions/`.
- Real-world acceptance: our Django and FastAPI repos must run out of the box via setup scripts (SPEC §12, 6b).
- Verify Claude Code CLI flags against the installed `claude --help`, and pin a minimum version in the helper.
