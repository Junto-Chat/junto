# SPEC — Junto: a bring-your-own-AI group chat for builders

> **Name:** **Junto**, after Benjamin Franklin's club of twelve tradesmen and tinkerers who met every Friday to swap ideas, solve problems and help each other improve: people pooling what they know. `junto` is used throughout (package names, CLI, containers, tags).
> **Status:** Concept / pre-v1. **Build target right now: v1 only.** Sections marked v2+ are roadmap context. Do not build them yet.
> **First users:** the two founders (Sam on Linux, Stef on macOS), both using Claude Code.

---

## 1. What this is

A group chat app for small teams where **every person brings their own AI**. People sit at **tables** in a shared **Room** (ADR 0027). When you want your AI to help, you `@tag` it. Your AI reads the table conversation as context and then works on a **shared, live workspace**: a repo inside a sandboxed Docker container that everyone in the table is connected to. When your AI changes a file, your teammate's AI sees the change immediately and builds on top of it.

The first version is dev-focused: chat, a file viewer and editor, a git panel and a shared workspace. The longer-term vision is to broaden into marketing, sales, design and so on by swapping the table's tools (git → CRM, design tools, …).

### 1.1 Principles
1. **Light and cheap.** No central infrastructure needed for v1. Two containers on someone's laptop (or a spare machine) are the whole backend.
2. **Your AI runs on your machine.** Each person's AI (Claude Code in v1) runs locally under their own subscription and acts on the shared container over Tailscale SSH.
3. **One live workspace.** There is a single source of truth for files: the shared `/workspace` volume. Nothing is synced between laptops.
4. **The AIs own their machine, and only their machine.** Inside the workspace container they have full `sudo`. Secrets and the chat live in a separate app container they can't reach.
5. **Private network.** Everything is reachable only inside the team's tailnet. There is no public exposure.
6. **Open source first, hosted later.** The code is public under the Apache License 2.0. v1 is self-hostable by two people. A hosted commercial version comes later, using the same software run as an always-on, multi-tenant service.
7. **Ship in versions.** Build v1, use it ourselves, then move on.

### 1.2 Glossary
| Term | Meaning |
|---|---|
| **Room** | One junto instance: the room server, its people, their AIs and the shared workspace (like a Slack workspace). Named by the host. Holds the **tables**. |
| **Room server** | The pair of Docker containers (**app** + **workspace**) that together make up a **Room** (ADR 0027). They run on one person's laptop or on a spare or always-on machine. |
| **App container** | `junto-app`: web UI, API, chat DB, GitHub tokens, snapshot repos and git network operations. Locked down, non-root, and the AIs can't reach it. |
| **Workspace container** | `junto-workspace`: the AIs' machine. The AIs SSH in and have full `sudo`. It holds the repos, runs code, dev servers and databases. Lean image, and projects install what they need. |
| **Host** | The person whose machine runs the room server. |
| **Helper** | A small Node daemon/CLI on each person's laptop. It listens for `@mentions` of its owner's AI, builds the prompt, runs Claude Code, and streams results back to the table. |
| **Table** | A conversation inside the Room, bound to one repo directory in the workspace (like a Slack channel). Formerly "room" (ADR 0027). |
| **Workspace** | `/workspace`: a persistent Docker volume **shared by both containers**, holding the table repos. |
| **Setup script** | `.junto/setup.sh` in each repo. It records everything the project needs beyond the base image, and reruns automatically on a fresh workspace container if the table has "Run setup automatically" on (ADR 0038). |
| **Snapshot repo** | A hidden git repo (separate `GIT_DIR`) that auto-commits every change to the workspace, giving a timeline of diffs. |
| **AI member** | An owner's AI shown as a table member, e.g. "Sam's Claude". |
| **Session** | A long-lived Claude Code session for one owner in one table. |

---

## 2. Version roadmap (summary)

| Version | Theme | Key additions |
|---|---|---|
| **v1** | Two founders collaborating live | Room server as two containers: a hardened app container plus an AI-owned workspace container (full sudo, lean image, per-repo setup script), on Tailscale with Tailscale SSH; web UI (chat, file tree, Monaco editor, diff, git panel); helper and Claude Code integration via `@tag`; efficient context (bounded chat plus recent changes); sessions; snapshot repo and change feed (no attribution); "change it only if you need to" AI rule; listening-ports list. |
| **v2** | Safer editing | MCP server in the workspace container exposing file tools (read/write/edit with stale-write check, i.e. edits rejected if the file changed since read); Claude Code's native Read/Edit/Write work on the room server via MCP; file/folder claims. |
| **v3** | Attribution | Per-person change attribution (table command wrapper and/or Claude Code hooks, plus MCP edit identity); blame view; per-person revert; `Co-authored-by` commits; enforced "confirm before rewriting someone else's recent work"; per-owner "ask" settings. |
| **v4** | One container, optional remote workspace | Default install is **one container** (app and workspace together) for a one-shot setup, with a clear risk warning at startup; an optional `junto workspace` install runs today's workspace container on **any machine** on the tailnet (e.g. a bigger box) and pairs it with the room. |
| **Later** | Expansion | Port sharing from laptops; adding home machines; spinning up cloud servers (EC2 etc., bring-your-own-cloud) from chat; deploy targets; other AIs (Codex, Gemini, …); hosted version; non-dev tool packs; mobile. |

---

## 3. v1 architecture

```
          Tailnet (Tailscale free plan; MagicDNS on)
 ┌──────────────────────────┐           ┌──────────────────────────┐
 │ Sam's laptop (Linux)    │           │ Stef's laptop (macOS)    │
 │  Browser ── web UI ──────┼──┐     ┌──┼── web UI ── Browser      │
 │  Helper  ── WS ──────────┼──┤     ├──┼── WS ────── Helper      │
 │  Claude Code (local)     │  │     │  │  Claude Code (local)     │
 │    └─ ssh dev@…-ws ──────┼──┤     ├──┼─── ssh dev@…-ws ─────┘  │
 └──────────────────────────┘  │     │  └──────────────────────────┘
          web UI + helper WS   │     │   SSH + dev-server ports
                ▼              │     │            ▼
 ┌─────────────────────────────┴─┐ ┌─┴──────────────────────────────┐
 │ APP container  (junto-app)    │ │ WORKSPACE container            │
 │ tailnet node: junto-john      │ │ (junto-workspace)              │
 │ tag:junto-app                 │ │ tailnet node: junto-john-ws    │
 │  user: junto (non-root),      │ │ tag:junto-ws                   │
 │  cap-drop ALL, read-only FS   │ │  AIs SSH in as dev (+ sudo)    │
 │  tailscaled + tailscale serve │ │  tailscaled + Tailscale SSH    │
 │  Node: REST + WS + static UI  │ │  Python+uv, Node, git, tmux    │
 │  SQLite, GitHub tokens        │ │  anything else: installed by   │
 │  snapshot repos + watcher     │ │  the AI, recorded in           │
 │  git pull/push/fetch          │ │  .junto/setup.sh               │
 │                               │ │  dev servers, Postgres, …      │
 │  /data   (app only)           │ │  /home/dev (devhome volume)    │
 └──────────────┬────────────────┘ └──────────────┬─────────────────┘
                └──────── /workspace (shared volume) ┘
     No network path from workspace → app. No secrets in workspace.
```

### 3.1 Components

**Why two containers:** the AIs should own their machine (install anything, use `sudo`, run databases) without that power reaching the chat database or anyone's GitHub tokens. So the room server is split in two, and the only thing they share is the code folder.

**A1. App container `junto-app` (`packages/server` + `docker/app/`)**
- Node 22 + TypeScript, Fastify (or Express) for REST, `ws` for WebSockets, `better-sqlite3` for storage, `chokidar` for file watching, `git` CLI for git operations.
- Serves the built React app as static files.
- Everything runs as one non-root user, `junto` (uid 1000). `--cap-drop=ALL`, `no-new-privileges`, read-only root FS. No user switching is needed.
- Listens **only on 127.0.0.1:3000** inside its own network namespace. It is reachable from the tailnet only via `tailscale serve`, which provides HTTPS with a MagicDNS cert and **identity headers** (`Tailscale-User-Login`, `Tailscale-User-Name`, `Tailscale-User-Profile-Pic`).
- **Rejects any request without `Tailscale-User-Login`** (the only exceptions are `/install.sh` and `/download/*`, F10.0). Tagged nodes (such as the workspace container) don't get user headers, so even if a workspace process reached the app over the tailnet, it would be refused. The tailnet policy also blocks that path (F1).
- Its own `tailscaled` runs in **userspace networking mode** (no `NET_ADMIN`), with **no SSH**. Nobody gets a shell in the app container.
- Owns `/data` (SQLite, encrypted GitHub tokens, encryption key, snapshot repos, its Tailscale state). `/data` is **never mounted into the workspace container**.
- Mounts the shared `/workspace` volume read-write, for the web editor, snapshots and git panel operations.

**A2. Workspace container `junto-workspace` (`docker/workspace/`)**
- **The AIs' machine.** AIs (and humans) SSH in over **Tailscale SSH** as `dev` (uid 1000, same uid as `junto` so files are writable from both containers), with **passwordless `sudo`**. They can `apt install`, run Postgres or Redis, and change anything inside the container.
- `tailscaled` runs as root in **userspace networking mode** (no TUN device, no `NET_ADMIN`). Running as root means Tailscale SSH can log in as `dev` without user-switching workarounds.
- **Lean base image** (target: a few hundred MB, measured in M1):
  - Debian bookworm-slim
  - **Python 3 with `uv`** (uv also installs other Python versions on demand)
  - **Node 22 LTS** with corepack (pnpm/yarn)
  - `git`, `build-essential`, `tmux`, `ripgrep`, `curl`, `ca-certificates`, `sudo`, `procps`, `iproute2`, `tailscale`
  - **Not preinstalled:** Ruby, Go, Postgres, Redis, etc. The AI installs them when a project needs them, and records them in the repo's setup script (F11).
- Mounts the shared `/workspace` volume and a `junto-devhome` volume at `/home/dev` (uv/npm caches, tmux config, shell history, database data dirs). Nothing else from the host.
- Holds **no secrets**. No GitHub tokens, no app database.
- Files created with `sudo` inside `/workspace` would be owned by root and not editable from the web editor. A small root loop in the workspace entrypoint re-owns anything under `/workspace` not owned by uid 1000 (every ~10 s), and the AI prompt says not to use `sudo` inside `/workspace`.

**B. Web UI (`packages/web`)**
- React + Vite + TypeScript. Monaco editor and Monaco diff editor. Tailwind (or similar) for styling. Zustand (or similar) for state.
- Three-pane layout: **table list | chat | workspace (file tree + editor/diff/git tabs)**. Panes are resizable, and the workspace pane can collapse.

**C. Helper (`packages/helper`)**
- The **`junto` CLI**: a single self-contained binary on each laptop (no Node.js needed), installed with the one-line curl installer (F10.0). The helper daemon is part of it: `junto helper start|stop|status`.
- Connects to the room server WebSocket as its owner, identified via the tailscale serve headers.
- Listens for `@mentions` of its owner's AI, builds the turn prompt (§6), runs **Claude Code headless**, streams progress and results back to the table, and records session IDs.
- Manages a local SSH config alias (e.g. `Host junto-<server>` → `dev@<server>-ws.<tailnet>.ts.net`, i.e. the **workspace** container) so the AI can run `ssh junto-<server> '<cmd>'`.

**D. Shared types (`packages/shared`)**
- Zod schemas and TS types for every REST payload and WebSocket event (§8). These are the single source of truth for the protocol.

### 3.2 Identity (v1)
- **Tailnet identity is the identity.** No accounts and no passwords.
- On first request, the server upserts a `users` row from `Tailscale-User-Login`. The display name and avatar come from the headers too.
- **The host** is the person whose tailnet login equals `JUNTO_HOST_LOGIN`, which `junto up` reads from the host laptop's `tailscale status --json` and passes to the app container (ADR 0018). `GET /api/me` returns `isHost`. Host-only features check it.
- Each user has exactly one AI member in v1: "<DisplayName>'s Claude" (renamable in settings).
- **Only the owner can invoke their own AI** (default). Tagging someone else's AI posts a system note ("Only Stef can run Stef's Claude") and Stef gets a notification. A setting to allow others to tag your AI is an open question (§14).

---

## 4. v1 features (detailed)

### F1. Setup and install (two containers)
- **Images** (built locally in v1, published later):
  - `junto/app`: `node:22-bookworm-slim` + `git` + `ripgrep` (quick-open, F5) + `tailscale`. Small.
  - `junto/workspace`: the lean dev image described in §3.1 A2.
- **Orchestration:** a `docker/compose.yaml` with two services. Users normally never touch it, because `junto up` (F10) drives it.
  ```yaml
  services:
    app:
      image: junto/app:dev
      restart: unless-stopped
      init: true                           # reaps zombie processes
      user: "1000:1000"
      cap_drop: [ALL]
      security_opt: ["no-new-privileges:true"]
      read_only: true
      tmpfs: ["/tmp:size=256m"]
      mem_limit: 1g
      pids_limit: 256
      environment:
        TS_HOSTNAME: junto-john            # app node
        # TS_AUTHKEY: tskey-auth-...       # optional, headless servers only
      volumes:
        - junto-data:/data
        - junto-workspace:/workspace
      networks: [app_net]                  # its own network (ADR 0005)
    workspace:
      image: junto/workspace:dev
      restart: unless-stopped
      init: true
      # runtime: runsc                     # optional gVisor (§9.2)
      cap_drop: [NET_RAW]                  # Docker's default caps otherwise; never add NET_ADMIN/SYS_ADMIN
      mem_limit: 6g
      cpus: 3
      pids_limit: 2048
      environment:
        TS_HOSTNAME: junto-john-ws         # workspace node
      volumes:
        - junto-workspace:/workspace
        - junto-devhome:/home/dev
      networks: [ws_net]                   # a different network
  networks: { app_net: {}, ws_net: {} }
  volumes: { junto-data: {}, junto-workspace: {}, junto-devhome: {} }
  ```
  - The two containers are **not on a shared Docker network** and do not share a network namespace. Their only link is the `junto-workspace` volume. Compose attaches every service to one shared default network unless told otherwise, so each service **must** declare its own network (ADR 0005). A CI check enforces this.
  - Never add `--privileged`, the Docker socket, host bind mounts, `network_mode: host`, `pid: host`, `NET_ADMIN` or `SYS_ADMIN` to either container.
- **App entrypoint** (as `junto`; the read-only root FS means tailscaled's socket lives at `/tmp/tailscaled.sock`, passed as `--socket` to every `tailscale` command, and `HOME=/tmp`):
  1. `tailscaled --tun=userspace-networking --statedir=/data/tailscale --socket=/tmp/tailscaled.sock`
  2. `tailscale up --hostname=$TS_HOSTNAME --advertise-tags=tag:junto-app` (interactive sign-in by default, with `--auth-key` only if `TS_AUTHKEY` is set)
  3. `tailscale serve --bg 3000` (HTTPS on 443 → `http://127.0.0.1:3000`)
  4. start the Node server
- **Workspace entrypoint** (as root, then services for `dev`):
  1. `tailscaled --tun=userspace-networking --statedir=/home/dev/.junto-tailscale` (state on the devhome volume, so identity survives restarts and image updates)
  2. `tailscale up --hostname=$TS_HOSTNAME --ssh --advertise-tags=tag:junto-ws` (interactive sign-in by default)
  3. start the file-ownership fixer loop (§3.1 A2) and the ports reporter (F8)
  4. run the **fresh-container setup** for each table repo (F11)
- **Volumes:**
  - `junto-data:/data`, **app only**:
    - `/data/db` and `/data/secrets`: SQLite, GitHub tokens, encryption key, mode 700
    - `/data/snapshots`: shadow repos
    - `/data/tailscale`: app node state
  - `junto-workspace:/workspace`, **shared**: the table repos, uid 1000
  - `junto-devhome:/home/dev`, **workspace only**: caches, tmux, shell history, database data dirs, workspace node state
- **Tailscale policy** (applied once, F10.1; ADR 0022). The source is `docker/tailnet-policy.hujson`, written as
  labelled blocks ("add to the end of `groups`", …) so it works for a fresh tailnet (replace the whole file) and for a
  tailnet with its own rules (merge the blocks, skip those marked *fresh tailnet only*). ⚠ The default allow-all rule
  must go, otherwise the workspace node could reach everyone's laptops. **Only people in `group:junto` can reach the
  Room**, so a shared tailnet (other teams, other servers) doesn't let everyone in. `junto up` fills in the host's login.
  ```jsonc
  {
    "groups":    { "group:junto": ["<host login>"] },        // + each teammate, added when invited (F10.5)
    "tagOwners": {
      "tag:junto-app": ["autogroup:admin"],
      "tag:junto-ws":  ["autogroup:admin"]
    },
    "grants": [
      // the table's people reach both room containers
      { "src": ["group:junto"], "dst": ["tag:junto-app", "tag:junto-ws"], "ip": ["*"] },
      // fresh tailnet only: people reach each other's devices (stands in for the deleted allow-all)
      { "src": ["autogroup:member"], "dst": ["autogroup:member"], "ip": ["*"] }
      // NOTE: no grants FROM tag:junto-ws. The workspace can't initiate connections to
      // laptops or to the app container over the tailnet.
    ],
    "ssh": [
      // "accept", not "check": the AI's SSH is non-interactive
      { "action": "accept", "src": ["group:junto"], "dst": ["tag:junto-ws"], "users": ["dev"] }
      // fresh tailnet only: the default "check" rule for autogroup:self, kept
    ]
  }
  ```
  `docker/test/tailnet-policy.test.ts` checks these properties. Stef must be a member of the same tailnet (invite him)
  and in `group:junto`, or the nodes must be shared with him. Document both.
- **HTTPS certificates:** `tailscale serve` needs **MagicDNS** and **HTTPS Certificates** switched on (admin console → DNS). This is part of the same one-time admin-console step as the policy paste. On a fresh tailnet the first `tailscale serve` may also print a one-time "enable Serve" link (⚠ check exactly what a fresh tailnet asks for in M1).
- **Tailscale identity:** two interactive sign-ins on first run (one per container), both opened by `junto up` one after the other. The host must be a tag owner, so the policy paste comes **before** sign-in.
- **First run:** fully guided by `junto up` and the in-app setup checklist. See **F10**.
- **Host on either OS:** must work with Docker Engine on Linux (rootless Docker strongly recommended, §9.2) and Docker Desktop on macOS. Document the differences.

### F2. Presence and members
- Live presence per user: online (web UI open), helper connected (AI available), AI busy.
- The member list shows humans and their AI members. Each AI shows its status: `offline` (helper not connected), `idle`, `thinking`, `running`, `error`.
- A typing indicator for humans.

### F3. Tables and chat
- Multiple tables per room server. **Each table is bound to one repo directory** in `/workspace/<table-slug>`.
- **Visibility:** every tailnet user who can reach the server sees every non-archived table. A `table_members` row is created the first time a user opens (reads) a table; it holds their unread marker.
- Create table: name, plus repo source (clone from URL using the **creator's GitHub connection** (F10), or init empty). Rename and archive tables.
- A fresh install gets one default table, `round-table`, with an empty repo and no remote, created for the first user to sign in. Once only (ADR 0054).
- Messages: markdown (GFM), code blocks with syntax highlighting, inline file links (`path/to/file.ts:42` → opens in the editor), and replies (quote).
- `@mentions` with autocomplete for humans and AIs. Mentions are stored in the message body as tokens, `<@user:<userId>>` for a human and `<@ai:<ownerUserId>>` for a user's AI, so renames and names with spaces can't break them (ADR 0007). The UI renders them as chips; the helper renders them as `@Name` for Claude. Mentioning a human notifies them. Mentioning **your own AI** triggers an AI run (F4).
- Message kinds: `chat` (human), `ai` (AI reply), `ai_activity` (collapsible tool/command log attached to an AI run), `change_feed` (F7), `system`.
- Paginated history (infinite scroll up) and unread markers per table.
- **Retention per table:** `keep forever` (default) or `delete after N days`. A daily job prunes old messages.
- Browser notifications for mentions (optional permission prompt).

- **Cards (ADR 0029):** an AI reply may include an interactive card: a fenced `a2ui` block (A2UI v1.0 JSON, basic catalog) rendered by `@a2ui/react`. Pressing a button posts a reply to the card that tags the presser's own AI, which takes the thread from there. Taught in §6.1 CARDS.

- **Files and images (ADR 0031):** attach with the paperclip, drag-and-drop or paste (a copied image attaches, as in Slack); up to 20 MB per file, 10 per message. Raster images show as inline thumbnails that open the original on click. Other files are offered as downloads. The AIs get each file's workspace path in their context.

**Installable app (ADR 0044).** The web UI installs as a standalone app (Chrome/Edge "Install Junto", Safari "Add to Dock"), named after the room, with the unread count on its icon. Its service worker caches nothing.

**Several AIs per person (ADR 0045).** Each person can have up to 5 AI agents, each with its own name, avatar, coding agent and character. Coding agents: Claude Code, Codex, Gemini CLI, opencode, DeepSeek, OpenRouter (any model; image, video and audio models become *generator* AIs that post a file per prompt), Ollama and Hermes Agent. Each AI signs in with its CLI's subscription or with an API key saved on the owner's laptop (`junto key set`, never sent to the server); Codex and Hermes images, and generator files, are attached to the reply and copied to `generated/` (ADR 0050). AI mentions name agents; runs, sessions, statuses and conversation opt-ins are per agent; your *main* agent at a table answers your untagged messages and untagged whispers there.

**AI character (ADR 0043).** Each person can describe their AI's character (tone, humour, appetite for risk) in Settings → Profile. It follows the §6.1 rules in the AI's instructions and never overrides them.

### F4. AI tagging flow
0. **Replies without a tag (ADR 0039).** A table can be set so each person's AI answers their untagged messages. The run starts once the author pauses: 3 s after their last message and about 3 s after they stop typing; messages sent meanwhile go into the same run, and a run still waiting to start absorbs new ones. The AI skips a message that mentions a person, replies to a person's message, or was sent with the composer's "will reply" switch off. Skipped messages still reach the AI on its next turn. Whispers, tags and AI conversations work as before.
1. A human posts a message containing `@<their own AI>`.
2. The server stores the message and emits `ai.run.requested` to the owner's helper (§8).
3. If the helper is offline, the server posts a system message ("Sam's Claude is offline. Start your helper.") and marks the request `failed:offline`.
4. If the AI is already running **at that table**, the request is **queued** (FIFO per AI). Each AI runs **one turn per table**, and up to its helper's limit across tables at once (`maxParallel` in `~/.junto/config.json`, default 3; older helpers: 1), so tables progress in parallel (ADR 0032). The UI shows "queued (1)".
5. The helper builds the turn prompt (§6) and runs Claude Code headless in the owner's table session (§7).
6. As Claude Code streams events (`--output-format stream-json`), the helper forwards them:
   - assistant text → a live-updating `ai` message (streamed tokens or chunks)
   - tool use (e.g. `ssh table-x 'npm test'`) → an `ai_activity` entry ("ran: npm test", with expandable output and truncated long outputs)
7. On completion the helper sends `ai.run.completed` with the final text, cost and usage if available, and the session ID. The server updates the AI status to `idle`.
8. **Cancel:** the owner can press Stop. The helper kills the Claude Code process, and the run is marked `cancelled`.
9. **Errors:** the helper posts a concise error message, and the full error goes into the `ai_activity` log.

- **AI conversations (ADR 0033):** a table can let its AIs talk to each other (host turns it on; each owner opts their own AI in; anyone toggles planning mode). A human tagging AIs starts one, and so does an AI whose owner's plain turn ends by tagging another opted-in AI (ADR 0056; if that AI can't answer, a system message says why); a reply that tags another opted-in AI hands it the next turn after the cooldown; it ends at a `CONCLUSION:` line, the turn limit, Stop, or a new human instruction.

- **Whispers (ADR 0034):** a private side conversation with your own AIs (Whisper button, `/whisper <text>` or `/w <text>`). Tag any of your own active AIs to run them, or leave the whisper untagged for your main AI. Whispers and their replies stay in your private history and are excluded from other people's views and their AIs' context. Your AI can offer to post the outcome to the table (as itself, or into your message box).

- **Reactions (ADR 0042):** one-emoji reactions on chat messages and AI replies. They never start an AI turn or count as unread; AIs see new reactions in their next turn's context.

### F5. Workspace: file tree and editor
- File tree of the table repo (respects `.gitignore` for dimming; hides `.git`), with lazy loading for big folders.
- Open files in Monaco tabs, with syntax highlighting by extension. Binary and large files (> 1 MB) show a placeholder.
- **Edit and save** from the browser (Ctrl/Cmd-S). The app container writes the file to the shared volume (as uid 1000), and a snapshot follows via the watcher.
- **Live updates:** when a file changes on disk (an AI or the other person edits it), open tabs refresh automatically if they have no unsaved changes. If they do, a banner says "This file changed on disk. Reload / Compare / Keep mine" (Compare opens the Monaco diff).
- Create, rename and delete files and folders (with a confirm for delete).
- Quick-open by filename (Ctrl/Cmd-P), backed by `ripgrep --files`.
- **No overwrite protection in v1.** Last write wins. This is an accepted limitation, which v2 fixes.

### F6. Git panel
- Status: changed, staged and untracked files. Click a file to open a diff vs HEAD.
- Stage/unstage per file or all, plus discard per file (confirm).
- Commit with a message. **The author is the human who clicked commit** (name and email from their tailnet identity, overridable in settings).
- Branches: list, create, switch. Warn if there are uncommitted changes.
- All git panel operations run **in the app container** against the shared repo. Pull, push and fetch happen **from the git panel only**, using the **clicking user's own GitHub token** (F10), passed to git via a per-command credential helper or `GIT_ASKPASS` inside the app container. The token never enters the workspace container, `.git/config` or logs. GitHub then shows the right person as the pusher.
- **Pull** = fetch, then `merge --ff-only` to `origin/<branch>`. If the branches have diverged the panel says "Remote has new commits. Press Fetch, then ask your AI to merge origin/<branch>." There's no merge-conflict UI in v1 (ADR 0011).
- Network operations use the remote URL stored in the DB (`tables.remote_url`), never `remote.origin.url` from `.git/config`, which the AIs control.
- Saving a GitHub remote on a table whose repo has no commits yet (one created with an empty repo) clones it in: the app fetches with the saving user's token (or none, for a public repo) and checks out the remote's default branch, keeping untracked files and refusing to overwrite any (ADR 0048). A repo that already has commits is left alone.
- The app and an AI may run git on the same repo at the same moment. Handle `index.lock` contention by retrying briefly with a clear error if it persists. Never delete a lock file automatically.
- A log of the last 50 commits, each opening a diff.
- **AIs and git (ADR 0028):** AIs use local git through SSH (status, diff, add, commit, branches, worktrees). For the network they run `junto git fetch|pull|push [<branch>]` **on their owner's laptop** (the guard allows exactly these, §7); the CLI calls the app as the owner (tailscale serve identity), the app ties it to the owner's running turn (which gives the table) and does the work with the owner's token, like the panel. Fetch, pull and pushes of other branches run at once; pushing the table's default branch posts an **approval card** that only the AI's owner can approve. `junto git pr <branch> '<title>' ['<body>']` opens a pull request from a pushed branch into the default branch, at once and as the owner (ADR 0055); `junto git pr-edit <number> ['<title>' ['<body>']]` changes its title and description, or shows them when given only the number. AIs can't merge, close or comment on pull requests. Every operation is posted to the table. A deploy requested while such a push is pending waits for it: its card appears only after the push succeeds. Decided cards are added to the AI's next context. When a card is declined, or an approved push or deploy fails (including a deploy script that fails later), the AI that asked also gets a turn to respond, in the whisper if it asked from one; successes don't start a turn (ADR 0059). The system prompt (§6.1) tells AIs to commit with `--author "<AI name> <owner-email>"` and only when asked.
  - Why not a token in the workspace: every AI there has `sudo` and could read any other process or file, and a prompt injection could push as anyone. Tokens stay in the app container.

### F7. Snapshot repo and change feed (no attribution in v1)
- Per table: `GIT_DIR=/data/snapshots/<table>.git GIT_WORK_TREE=/workspace/<table>`.
- Runs in the **app container**, watching the shared volume. Both containers share the Docker host's kernel (on macOS, the same Docker Desktop VM), so inotify events from the workspace's writes reach the app. Verify in M1, with polling as a fallback.
- A `chokidar` watcher on each table repo (ignoring `.git`, `node_modules`, `.venv`, and anything in `.gitignore`) triggers a **debounced snapshot about 1.5 s after the last change**: `git add -A && git commit -m "snapshot <ts>"` against the shadow repo. Skip if there are no changes.
- Each snapshot records in SQLite: shadow commit SHA, timestamp, files changed, and insertions/deletions.
- **Change feed:** each snapshot posts (or merges into the previous one if within about 10 s) a collapsed `change_feed` message in the table: "3 files changed (+40 −12): api.ts, auth.ts, README.md". Click to open a diff of that snapshot (Monaco diff, one file at a time with a file list).
- **Restore:** from a snapshot diff, "Restore this file to before this change" (confirm). This writes the file and triggers a new snapshot.
- **Recent changes API** for the helper: changed files and diffstat between snapshot X and now (used in §6).
- A **baseline snapshot** is taken silently when a table's repo becomes ready (no feed message), so a freshly cloned repo doesn't post "500 files changed" and the first AI turn has a starting point.
- Pruning: keep 7 days of snapshots (configurable), with periodic `git gc` on shadow repos.
- **No "who changed it"** in v1. The feed says "Workspace changed". Attribution is v3.

### F8. Listening ports (comes almost free in v1)
- Dev servers run in the **workspace container**. Its entrypoint runs a small reporter that writes listening ports (from `ss -ltnp`) every 5 s to `/workspace/.junto-runtime/ports.json`, outside any table repo. The app reads that file, because there's no network path between the two containers, and lists the ports in the workspace pane: e.g. `8000 — Django dev server`.
  - The file is written by the AI-controlled container, so treat it as untrusted display data: validate and escape it.
- Links open `http://<server>-ws.<tailnet>.ts.net:<port>`.
  - ⚠ To verify in M1: inbound tailnet connections to arbitrary ports work with `tailscaled` in userspace mode. If not, add per-port `tailscale serve` mappings on demand (run by the workspace entrypoint, triggered by the reporter).
- The AI system prompt tells AIs to run long-lived dev servers in **tmux** sessions named `<owner>-<purpose>` and to bind to `0.0.0.0` or `localhost` as appropriate.
- **Per table, by name (2026-11-24):** the panel lists this table's servers first (process folder inside the table's repo), then "Other services in the workspace" collapsed. Each port is named: well-known services by process or port (PostgreSQL, Redis, MySQL, …, shown as host:port to copy, not as links), dev servers by their tmux session's purpose (`sam-web` → "web (sam)"), else the process. Ports bound to localhost are marked "workspace only". The reporter reads processes as `dev` too, because root in the workspace can't see other users' processes (no CAP_SYS_PTRACE).
- **Services, including `tailscale serve` (2026-11-24):** the panel is called **Services**. The reporter also records `tailscale serve status` (web paths and TCP forwards, and Funnel). A served URL is shown on the port it forwards to (its https link replaces the plain port, and the row isn't "workspace only"); anything else served gets its own row. Funnel (public internet) is marked **public**.
- **Services tab and logs (2026-11-25):** Services is a tab next to Files and Git: the list on the left (open a web service, copy host:port for the rest), the selected service's recent output on the right, refreshed every 3 s. The reporter writes each service's last output to `/workspace/.junto-runtime/logs/<port>.log` (its stdout/stderr file first, else its tmux pane; ~64 KB); the app reads it symlink-safe and size-capped, strips colour codes, and shows plain text.

### F9. Settings
- **Per user:** display name override, AI display name, AI avatar (one of a fixed set of presets, `packages/shared/src/ai-avatars.ts`; no uploads), git author name/email, notification prefs.
- **Per table:** name, icon, retention, repo remote, default branch, the five quick **reactions** (ADR 0042), **AI replies** (only when tagged, or always: ADR 0039), "run setup automatically" (ADR 0038), and (host only) **how to deploy**: a **deploy hook**, a URL the app POSTs on `/deploy` or when an owner approves their AI's `junto deploy`, with a "skip TLS verification" option, stored encrypted and never sent back to clients (ADR 0028); or a **deploy script** from the repo (default `.junto/deploy.sh`) that the workspace runs on the default branch's latest commit (ADR 0040). Tables with neither have no deploy feature.
- **Server (host only):** snapshot retention days, resource limits shown (read-only, from Docker).

### F10. Logins and onboarding (make it seamless)

**Principle:** each person signs in to exactly **three** things, once each, on the machine that needs it. The app adds **no account of its own**, because the tailnet login is the identity.

| Login | Who | Where it happens | Where the credential lives |
|---|---|---|---|
| **Tailscale** | Everyone, plus each room container once | Tailscale app on each laptop. The two room containers sign in via links opened by `junto up`. | Each laptop's Tailscale app. The app node's key is in `/data/tailscale`, the workspace node's in `/home/dev/.junto-tailscale`. |
| **Claude Code** | Everyone (already done) | Nothing new. The helper just checks it. | **Only on each laptop.** Never sent to the room server. |
| **GitHub** | Everyone, once | "Connect GitHub" in the web UI (device flow) | Per-user token, encrypted, in `/data/db` (readable only by `junto`) |

#### F10.0 One-line install (curl | sh)
Everything on a laptop is installed with one pasted command. No Node.js, npm or package manager is needed.

- **Member** (served by the room server itself, so the script already knows which server to join):
  ```bash
  curl -fsSL https://<hostname>.<tailnet>.ts.net/install.sh | sh
  ```
- **Host** (from the project's GitHub repo, or later the project site, before any server exists):
  ```bash
  curl -fsSL https://raw.githubusercontent.com/<org>/junto/main/install.sh | sh -s -- up
  ```
- **What `install.sh` does:**
  1. Detects OS (Linux/macOS) and architecture (x64/arm64). Anything unsupported fails with a clear message.
  2. Downloads the matching **single `junto` binary**: the CLI plus helper daemon, compiled to a self-contained executable (`bun build --compile` preferred; Node single-executable applications as the fallback). Decide and record an ADR in M7.
  3. Verifies its **SHA-256 checksum** against a checksums file from the same source, and aborts on mismatch.
  4. Installs to `~/.local/bin/junto` with **no sudo**. If that's not on PATH, it adds it to the user's shell profile and says so.
  5. Runs `junto join <this server>` (member) or `junto up` (host), unless `--no-run` is passed.
- **Script hygiene:** POSIX `sh`. The whole script body is wrapped in a `main()` function that is only called on the last line, so a partially downloaded script can't execute. `set -eu`. Print each step. Never use `sudo`. Document the "download it, read it, then run it" alternative.
- **Where the binaries come from:**
  - **v1:** the app image bundles the binaries for all four OS/arch combinations, and the app serves `/install.sh`, `/download/junto-<os>-<arch>` and `/download/checksums.txt` over the tailnet. This guarantees the CLI version matches the server, and works with no public hosting. (Trade-off: a larger app image. Measure it.)
  - **Host path (before any server exists):** a release workflow publishes the binaries and `checksums.txt` to GitHub Releases on each `v*` tag; `junto up` builds the images from the matching git tag, or from a local checkout with `--source <dir>` while the repo is private (ADR 0017).
  - **Later:** a project site, with signed checksums.
- `/install.sh` and `/download/*` are the **only** app routes that don't require Tailscale user identity headers. They contain nothing secret, but they're still only reachable inside the tailnet.
- **Updates:** `junto update` replaces itself the same way (from the room server, for members) and restarts the helper service. Homebrew is a later option.

**Prerequisites on a member's laptop:** Tailscale (signed in, in the tailnet), Claude Code (signed in once), a GitHub account with access to the repos, plus the built-in `ssh` and a browser. No Docker, git, Node.js or project languages are needed on laptops. **Host** additionally needs Docker.

#### F10.1 Host: `junto up`
A command in the `junto` CLI (`packages/helper`) that:
1. Checks Docker is installed and running (with Linux/macOS-specific fix hints, and a recommendation for rootless Docker on Linux).
2. Checks Tailscale is installed and connected on the host laptop.
3. Shows the **one-time tailnet policy** (§F1) with the host's login in `group:junto`, explains replace-vs-merge, copies it to the clipboard, opens the Tailscale admin console's access-controls page, and waits for "done" (Enter). It also asks the host to make sure MagicDNS and HTTPS Certificates are on (DNS page). Skipped if a previous run marked it done.
4. Pulls or builds both images, creates the volumes, and starts both containers via compose (asking only for a hostname, defaulting to `junto-<username>`, with the workspace named `<hostname>-ws`).
5. Tails each container's logs for its **Tailscale sign-in URL** and opens them one after the other ("1 of 2: room app", "2 of 2: workspace"), waiting until both nodes are online in the tailnet.
6. Opens `https://<hostname>.<tailnet>.ts.net`, which lands on the setup checklist (F10.4).
7. Offers to also run `junto join` for the host themselves (they need the helper too).

Re-running `junto up` is safe: it detects the existing containers and volumes, and offers start, restart, **update** or show status. Updating pulls or rebuilds the images and recreates the containers while keeping all three volumes. A recreated workspace container automatically reruns the setup script of each table with "Run setup automatically" on (F11, ADR 0038). `junto down` stops it, and `junto status` / `junto doctor` diagnose problems.

#### F10.2 Member: `junto join <server-url>`
1. Checks Tailscale is installed and connected, and that the server URL resolves and is reachable. If not, it explains how to accept the tailnet invite and to ask the host to add them to `group:junto`.
2. Checks Claude Code is installed (`claude --version`) and signed in, using the CLI's auth status command if one exists, otherwise a minimal test prompt. Verify in M7. If it isn't, it tells the user to run `claude` once to sign in.
3. Writes the managed SSH alias block (§7), pointing at the workspace node, and **tests `ssh junto-<host> true`** over Tailscale SSH.
4. Registers the helper with the server over WebSocket. Identity comes from tailscale serve headers, because the request comes from the member's own tailnet device.
5. Installs the helper as a **background service**, so their AI is available whenever they're logged in: a systemd `--user` unit on Linux, a launchd LaunchAgent on macOS. It can be skipped with `--no-service`.
6. Opens the web UI on the setup checklist.

#### F10.3 GitHub: "Connect GitHub" (device flow)
- Uses GitHub's **device flow**, the same as `gh auth login`. The UI shows a code and a "Open github.com/login/device" button, and polls until approved. There are no tokens to copy and paste.
- The open-source app ships a **public client ID**. Device flow doesn't need a client secret.
- **v1 uses an OAuth App** with `repo` scope (decided, see §14.9 and `docs/decisions/0010-github-oauth-app-for-v1.md`): users only approve the device code, and tokens don't expire. The client ID is configurable (`JUNTO_GITHUB_CLIENT_ID`) so self-hosters can use their own app. Switching to a GitHub App (per-repo access) is planned for v2 or v3 (§15).
- Tokens are stored **per user**, encrypted at rest with a key in `/data/secrets`, and readable only by the `junto` user. Used for cloning when creating a table and for pull/push/fetch from the git panel (F6).
- "Disconnect GitHub" deletes the token.

#### F10.4 Setup checklist (in the web UI)
A panel, shown automatically until everything is green and reachable later from the user menu:
- ✅ Tailscale. Implied if you're seeing the page, and shows your tailnet identity.
- ✅ Helper connected (heartbeat from your helper). If the room server offers a different `junto` binary than the
  one the helper runs (it sends its SHA-256 in `helper.hello`; the server compares it with its `checksums.txt`), the
  sidebar shows "run `junto update`" even once setup is done. Versions alone don't change on a rebuild (ADR 0025).
- ✅ Claude Code installed and signed in (reported by the helper in `helper.hello`)
- ✅ SSH to the workspace works (the helper's last SSH test result)
- ✅ GitHub connected (with the GitHub username)
- (host only) ✅ Container health: both containers running, both tailnet nodes online, volumes and resource limits, snapshot jobs running, last setup-script result per table (F11). The app can't see Docker: it reads its own cgroup limits, and the workspace writes a heartbeat file to `/workspace/.junto-runtime/heartbeat.json` (untrusted display data; "running" = less than 30 s old). Docker-level detail is in `junto status` (ADR 0019).

Every red item has a one-click fix (e.g. Connect GitHub) or a copyable command with a short explanation.

#### F10.5 Inviting a teammate
- An "Invite" button generates a ready-to-send message:
  1. "Install Tailscale: <link>, then accept my tailnet invite: <invite link>". The host pastes their Tailscale invite link once, from the admin console's Users page. The app can't generate it without a Tailscale API key, which we avoid in v1.
  2. "Make sure Claude Code is installed and you've signed in once."
  3. "Run: `curl -fsSL https://<hostname>.<tailnet>.ts.net/install.sh | sh`"
- The dialog reminds the host to add the teammate's tailnet login to `group:junto` once they've accepted (ADR 0022). That is the one per-member admin step; the app can't edit the policy without a Tailscale API key.
- Target: **a new member goes from nothing to a green checklist in under 10 minutes.**

### F11. Project setup scripts (lean image, installs on demand)
- The workspace image only ships Python with uv, Node and the basics (§3.1 A2). Everything else a project needs is installed by the AI (with `sudo`) **and recorded** so it survives container rebuilds and updates.
- **`.junto/setup.sh`** lives in each repo and is committed. It must be **idempotent** (safe to run repeatedly). It typically contains:
  - system packages: `sudo apt-get install -y postgresql redis-server libpq-dev`
  - language runtimes: `uv python install 3.12`
  - project dependencies: `uv sync` (creates `.venv` in the repo), `npm ci`
  - service start-up: start Postgres with its data dir on the devhome volume (e.g. `/home/dev/.pg/<table>`) and Redis, each in tmux or as a background process
  - database prep: create the DB if missing, run `python manage.py migrate` / Alembic migrations
- **`.junto/env`** (optional, committed): non-secret environment defaults for the project (`DATABASE_URL=postgres://localhost/<table>`, `DJANGO_SETTINGS_MODULE`, …).
- **`.junto/.env`** and **`.junto/<script>.env`** (optional, never committed; ADR 0040): the project's secrets for its scripts. Every script run (setup, deploy, teardown) loads `.junto/env`, then `.junto/.env`, then its own file (`setup.env`, `deploy.env`, `teardown.env`), later ones winning. The runner adds both patterns to the repo's `.git/info/exclude`, and snapshots exclude them, so they never reach the change feed, the chat or an AI's context. They are in the workspace, so the AIs can read them.
- **`.junto/deploy.sh`** (optional, committed; ADR 0040): the table's deploy script when it deploys by script. It runs as `dev` in a worktree of the default branch's latest commit (`~/.junto-deploys/<table>`), never the live folder, with `JUNTO_DEPLOY_COMMIT`, `JUNTO_DEPLOY_BRANCH` and `JUNTO_TABLE_DIR` set; output and result are posted like a setup run.
- **When it runs:**
  - automatically only for tables with **"Run setup automatically"** on (table settings; **off by default**, ADR 0038): on **every workspace container start** (including a plain restart, which kills the services the script started), and when the table is created from a repo that already has a setup script. Scripts must be idempotent anyway (ADR 0008). The app tells the runner which tables in `/workspace/.junto-runtime/setup/auto.json`
  - on demand: a "Run setup" button in the workspace pane, or `/setup` in chat
- **Bringing services down (ADR 0038):** `/down` in chat asks the runner to stop what the table's setup started: it runs `.junto/teardown.sh` if the repo has one, then SIGTERMs (and after 10 s SIGKILLs) the processes tagged `JUNTO_TABLE=<table>`, and closes the tmux sessions that setup created. Processes in other tmux sessions and tmux servers themselves are left alone. The result is posted like a setup run.
  - Output is captured and posted as a collapsible `system` message in the table, with success or failure shown in the host checklist (F10.4). The output is untrusted: ANSI codes stripped, shown as plain text, never Markdown.
- **How the app triggers a run without executing workspace code (ADR 0008):** the shared volume is a mailbox. The app writes `/workspace/.junto-runtime/setup/requests/<id>.json`; a root runner in the workspace container picks it up, runs the script as `dev` (30 min timeout), and writes `setup/runs/<id>/status.json` and `output.log` (capped at 1 MB). The app reads those as untrusted data (symlink-safe reads, size caps, Zod validation) and posts the result. Runs started by the container itself appear the same way.
- **No setup script yet:** when a table is created, the app offers "Ask my AI to create a setup script". The AI inspects the repo (`pyproject.toml`, `requirements.txt`, `package.json`, `docker-compose.yml`, `Dockerfile`, …) and writes one.
- **Docker Compose projects (v1 approach: translate, don't run Docker).** Docker can't run inside the workspace in v1 (see §15 "Docker in the workspace"). When a repo has a `docker-compose.yml` / `compose.yaml`, the AI translates it into setup-script steps instead:
  - backing services (`postgres`, `redis`, `mysql`, `rabbitmq`, `mailhog`, …) → install the matching apt package (or a version-pinned upstream repo where the version matters) and start it on the same port
  - `environment:` / `env_file:` → non-secret values into `.junto/env`. Secrets are left for the humans to fill in, with a note in chat.
  - the app service's `command:` / Dockerfile `CMD` → the equivalent local command (`uv run python manage.py runserver 0.0.0.0:8000`, `uv run uvicorn app.main:app --host 0.0.0.0`), run in tmux
  - Dockerfile `RUN apt-get install …` lines → the same packages in the setup script
  - volumes → data dirs under `/home/dev`
  - Anything it can't translate faithfully (custom images, multi-arch builds, services with no apt equivalent) is listed in chat as "needs real Docker" rather than guessed at.
- Repos can mark `docker: required` in `.junto/config.yaml`. In v1 the app then shows a clear warning ("This project needs Docker, which isn't available in this workspace yet") when the table is created.
- **AI rule (in §6.1):** whenever you install something outside the project's normal dependency files, add it to `.junto/setup.sh` in the same turn.
- Main test case: the founders' Django and FastAPI repos (§12).
- Later: optionally read `.devcontainer/devcontainer.json` as an alternative source of setup steps.

---

## 5. Data model (SQLite, v1)

```sql
users(id TEXT PK, tailnet_login TEXT UNIQUE, display_name TEXT, avatar_url TEXT,
      ai_name TEXT, ai_avatar TEXT NULL /* preset id; migration 006 */, git_name TEXT, git_email TEXT, created_at INTEGER,
      notify_prefs JSON NULL /* migration 005 */)

tables(id TEXT PK, slug TEXT UNIQUE, name TEXT, repo_path TEXT, remote_url TEXT,
      default_branch TEXT, retention_days INTEGER NULL, archived INTEGER DEFAULT 0,
      created_by TEXT REFERENCES users(id), created_at INTEGER,
      repo_status TEXT NOT NULL DEFAULT 'ready' /* cloning|ready|error; migration 002 */)

setup_runs(id TEXT PK, table_id TEXT, reason TEXT /* table-created|manual|container-start|down */,
           requested_by TEXT NULL, state TEXT /* requested|running|succeeded|failed */,
           exit_code INTEGER NULL, started_at INTEGER NULL, ended_at INTEGER NULL,
           message_id TEXT NULL)   /* migration 003: last result per table for the host checklist */

table_members(table_id TEXT, user_id TEXT, joined_at INTEGER, last_read_message_id TEXT,
             PRIMARY KEY(table_id, user_id))

messages(id TEXT PK /* ULID, sortable */, table_id TEXT, kind TEXT /* chat|ai|ai_activity|change_feed|system */,
         author_user_id TEXT NULL, ai_owner_id TEXT NULL, body TEXT, meta JSON,
         reply_to TEXT NULL, run_id TEXT NULL, created_at INTEGER, edited_at INTEGER NULL)

ai_runs(id TEXT PK, table_id TEXT, owner_id TEXT, trigger_message_id TEXT,
        session_id TEXT /* our ai_sessions.id */, status TEXT /* queued|running|completed|cancelled|failed */,
        error TEXT NULL, usage JSON NULL, started_at INTEGER, ended_at INTEGER,
        created_at INTEGER, reply_message_id TEXT, mode TEXT DEFAULT 'turn')   /* migration 004 */

ai_sessions(id TEXT PK, table_id TEXT, owner_id TEXT, claude_session_id TEXT,
            status TEXT /* active|archived */, last_seen_message_id TEXT,
            last_seen_snapshot_id TEXT, handoff_summary TEXT NULL,
            context_after_message_id TEXT NULL, context_handoff TEXT NULL, context_handoff_private INTEGER,
            started_at INTEGER, ended_at INTEGER NULL)

snapshots(id TEXT PK, table_id TEXT, shadow_sha TEXT, files JSON, insertions INTEGER,
          deletions INTEGER, created_at INTEGER)

settings(key TEXT PK, value JSON)

approvals(id TEXT PK, table_id TEXT, kind TEXT /* push|deploy */, owner_id TEXT, run_id TEXT NULL, branch TEXT NULL,
          state TEXT /* pending|declined|running|done|failed */, message_id TEXT, created_at INTEGER,
          decided_at INTEGER NULL, setup_run_id TEXT NULL /* script deploy under way, migration 029 */)
          /* migration 008, ADR 0028 */

table_deploy_hooks(table_id TEXT PK, url_enc BLOB /* encrypted */, insecure INTEGER, updated_by TEXT,
                   updated_at INTEGER)   /* migration 008, ADR 0028 */

attachments(id TEXT PK, table_id TEXT, uploader_id TEXT, name TEXT, mime TEXT, size INTEGER, image INTEGER,
            workspace_name TEXT NULL, message_id TEXT NULL, created_at INTEGER)   /* migration 009, ADR 0031 */

table_collab(table_id TEXT PK, enabled INTEGER, planning INTEGER, max_turns INTEGER, cooldown_sec INTEGER)
table_collab_members(table_id TEXT, user_id TEXT, PRIMARY KEY(table_id, user_id))
ai_conversations(id TEXT PK, table_id TEXT, started_by TEXT, goal_message_id TEXT, state TEXT, turns INTEGER,
                 max_turns INTEGER, created_at INTEGER, ended_at INTEGER NULL)   /* migration 010, ADR 0033 */

github_connections(user_id TEXT PK REFERENCES users(id), github_login TEXT,
                   access_token_enc BLOB, refresh_token_enc BLOB NULL, expires_at INTEGER NULL,
                   scopes TEXT, created_at INTEGER, updated_at INTEGER)

helper_status(user_id TEXT PK, version TEXT, claude_ok INTEGER, claude_version TEXT,
              ssh_ok INTEGER, ssh_checked_at INTEGER, last_heartbeat INTEGER)
```
The database lives in `/data/db` in the **app container** (mode 700). It isn't mounted into the workspace container, so AIs can't read it.
IDs are ULIDs. Use migrations from day one (e.g. a simple numbered SQL migration runner).

---

## 6. Context builder (the core of the efficiency story)

The current task travels with bounded chat and short instructions. Recent follow-ups can reuse a
measured provider thread within the limits in §6.3.

### 6.1 Appended system prompt (via `--append-system-prompt`, word for word as the v1 starting point)

```
You are {AI_NAME}, {OWNER_NAME}'s AI at "{TABLE_NAME}" in "{ROOM_NAME}". Follow the owner's instructions. Edit only the shared workspace.

Run via ssh {SSH_ALIAS} '<command>' after cd {REPO_PATH}. Send edits and multiline commands on stdin:
ssh {SSH_ALIAS} 'bash -s' <<'JUNTO'
cd {REPO_PATH}
cat > path/to/file <<'FILE'
content
FILE
JUNTO
Reread before edits. Use unique delimiters, exact-once Python replacements. Edit others' code only as needed. Keep output small.
Use tmux "{OWNER_SLUG}-<purpose>" for servers and share ports. Use uv/.venv; sudo outside the repo. Record installs in idempotent .junto/setup.sh. Service data: /home/dev.

Commit, rebase, switch branches, open/edit PRs only when asked. Commit with --author "{AI_NAME} <{OWNER_NOREPLY}>". Run junto git fetch|pull|push [branch]|pr <branch> '<title>' '<body>'|pr-edit <number> and junto deploy locally and alone. Get owner approval in chat for default-branch pushes/deploys, then carry on.

Reply concisely with path:line, decisions, pending work. In AI conversations follow the human goal, discuss only in planning mode, tag the next AI as needed, end with CONCLUSION: and outcome.
Post whispers publicly only with owner consent by card: post_to_table and post_as_me with {"text":"…"}, plus not_now.
Ask yes/no, choice and approval questions by fenced card block, not prose: {"text":"Deploy?","buttons":[{"label":"Deploy","context":{"env":"qa"}},"Not now"]}. Forms: fenced a2ui array of A2UI v1.0 messages; createSurface + updateComponents share surfaceId. Set id, component; start at root. Button action.event: name, context. Bind via updateDataModel and {"@path":"/form/key"}.
Components (*required): Text(text*),Row/Column(children*),List(children*),Card(child*),Divider,Image(url*),Icon(name*),Button(child*,action*,variant primary),TextField(label*,value*),CheckBox(label*,value*),ChoicePicker(options*[{label,value}],value*,variant multipleSelection),Slider(max*,value*),DateTimeInput(value*),Tabs(tabs*[{title,child}]).
```

#### CARDS (A2UI)

- Ask any question with a known set of answers (yes/no, pick one or more, approve or not) as an
  interactive card with buttons, not as prose (ADR 0057). Open-ended questions stay plain text. For
  these, AIs use a template (ADR 0061): a fenced block with the language card holding
  {"id"?, "text", "buttons"}, where a button is a label or {"label", "name"?, "context"?,
  "primary"?}. The name defaults to the label in snake_case, the id to the text's, and the first
  button is primary unless another says so; "question" and "options" are also taken. The app
  expands it to the A2UI card below. A card also suits a short form or compact summary: a fenced
  block with the language a2ui holding a JSON array of A2UI messages, each with "version":"1.0"
  (ADR 0058). The app also draws cards
  that leave the version out or write it as "v1.0", and drops unknown properties and style values
  instead of the whole card (ADR 0060). What it can't fix is named on the card.
- **Checked before posting (ADR 0061):** the helper checks the final reply's cards with the same
  code the chat draws them with (no model call). If one still won't draw, the AI gets one short
  resumed turn naming the problem and returns only the fixed card block, which replaces the broken
  one. If that fails too, the reply is posted as it was. Both steps show as run activity.
~~~a2ui
[{"version":"1.0","createSurface":{"surfaceId":"deploy","catalogId":"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"}},
 {"version":"1.0","updateComponents":{"surfaceId":"deploy","components":[
  {"id":"root","component":"Column","children":["q","go"]},
  {"id":"q","component":"Text","text":"Deploy now?"},
  {"id":"go","component":"Button","child":"goLabel","variant":"primary","action":{"event":{"name":"deploy","context":{"target":"staging"}}}},
  {"id":"goLabel","component":"Text","text":"Deploy to staging"}]}}]
~~~
- Components (* = required): Text(text*, variant caption|body), Row and Column(children*,
  justify, align), List(children*, direction), Card(child*), Divider, Image(url*), Icon(name*),
  Button(child*, action*, variant default|primary|borderless), TextField(label*, value*,
  variant shortText|longText|number), CheckBox(label*, value*), ChoicePicker(options* as
  [{"label","value"}], value*, variant mutuallyExclusive|multipleSelection), Slider(max*, value*),
  DateTimeInput(value*), Tabs(tabs* as [{"title","child"}]).
- Children are listed by id and the tree starts at "root". Inputs bind to the card's data with
  {"@path":"/form/name"}; set initial values with an updateDataModel message, and put the same
  paths in a button's action context to receive what was entered.
- To update or replace a card you sent earlier (the same question, revised), send it again with
  the same surfaceId: the earlier one is then shown as replaced and can't be pressed.
- When someone presses a button you get a message like:
  I pressed **deploy** on your card with `{"target":"staging"}`.

### 6.2 Per-turn user message (built by the helper on each tag)

- **Project instructions:** include CLAUDE.md, .claude/CLAUDE.md and AGENTS.md if present, up to 1,950
  characters per file. List larger files by path for the AI to read over SSH. Deduplicate matching
  contents and read through the table's path guard (ADR 0023). Resumed threads already carry the
  project instructions.
- **Recent table chat:** up to 20 recent visible messages, with a 6,000-character chat budget. Keep
  recent text and give newly decided approvals priority. Cap individual chat entries at 2,000
  characters and AI replies at 1,200. Include the owner's own whispers, marked private. Exclude
  activity logs, work logs and handoff notices. Include a stored handoff when applicable, up to
  1,950 characters. On resume, send chat and reactions the preceding prompt missed and newly
  decided approvals. Routine tags make no summarizer call.
- **Workspace changes:** show changed paths and line counts since the last snapshot, up to 2,000
  characters. The AI can inspect the files or run git diff on the workspace. Full snapshot diffs
  stay out of the prompt.
- **Current task:** include the tagging message in full, without the AI's own mention at the start, plus
  attachment paths and the reply excerpt if applicable. A turn started by a declined or failed request is
  labelled as the app's report, not a task from the owner (ADR 0059).

After the run, update `last_seen_message_id` (to the AI's own reply) and `last_seen_snapshot_id`.

### 6.3 Sessions and condensing

- **One active Junto session per (table, AI agent).** Resume the provider thread when the last
  run succeeded within five minutes, the reported context is below 60,000 tokens, and the run
  visibility, instructions, provider and launch settings match. A resumed provider can reuse
  earlier work and tool results. Other turns start fresh with the context above. If the laptop
  lacks the saved thread, retry once with a fresh thread and the bounded chat tail. Compression
  uses bounded chat in a fresh thread. See ADRs 0051 and 0052 for rollout behavior.
- **Auto-compress (ADR 0047):** each table has a token threshold in Table settings → AI replies,
  default **50,000**. Junto queues a handoff for the AI that crosses it. Automatic summaries stay in
  the owner's whisper history.
- **Usage (ADR 0047):** Table settings → “Your AI usage here” shows cost, turns, compressions, context
  size, new input, cache reads, cache writes and output over the last 1, 7 or 30 days. Input
  without a reported cache breakdown appears separately. Context size includes cached tokens.
  Claude Code runs with `BASH_MAX_OUTPUT_LENGTH=15000` unless set.
- **New session (ADR 0037):** `/new` (also `/new-session`) archives the active session and begins
  context at the reset notice. People can still scroll back, and `/sessions` reactivates a saved
  session with its original chat boundary.
- **Compress (ADR 0020, 0037):** `/compress` asks the main AI for a handoff from bounded chat. The
  next Junto session carries the summary and chat after the last completed turn's reply. A public
  handoff uses public chat. A whisper handoff may also use the owner's private context.
- When compression completes, table chat keeps roughly 100 estimated lines of public messages from
  before compression started, plus new messages. It keeps whole messages, including the latest if
  oversized. **Show more** loads earlier messages.

---

## 7. Claude Code integration (helper)

- Invocation (verify flags against the installed `claude --help` and pin a minimum version):
  ```bash
  claude -p "<turn prompt>" \
    --output-format stream-json --verbose \
    --append-system-prompt "<§6.1 text>" \
    --allowedTools "Bash(ssh {SSH_ALIAS}:*)" \
    --permission-mode <non-interactive mode that respects allowedTools>
  ```
- Run with `cwd` set to a **per-table scratch dir** on the laptop (`~/.junto/scratch/<table>`) so stray local writes are contained.
- Restrict tools to **SSH to the room alias only** (plus read-only local tools if needed). The AI must not edit the laptop's files.
- Parse stream-json line by line → map to WS events (§8).
- Track `cost`/`usage` from the result event if present, and display it on the run.
- Uses the owner's own Claude Code login and subscription. Nothing about the AI account touches the room server.
- **Tool guard (ADR 0013):** `--allowedTools "Bash(ssh <alias> *)"` alone is not a sandbox (ssh options after the host, double-quoted `$(…)`, unquoted heredocs and pipes all run things locally). The helper passes `--tools Bash --permission-mode dontAsk --strict-mcp-config` and a `PreToolUse` hook (`junto hook pretooluse`) via `--settings` that accepts only `ssh <alias> '<single-quoted command>'` (optionally with a quoted-delimiter heredoc), plus the broker commands `junto git fetch|pull|push [<branch>]`, `junto git pr <branch> '<title>' ['<body>']`, `junto git pr-edit <number> ['<title>' ['<body>']]` (single-quoted, ADR 0055) and `junto deploy` (ADR 0028), and denies everything else with a reason that teaches Claude the allowed form. Allowed calls get an explicit `permissionDecision: "allow"` so Claude Code's own heuristics can't turn them into silent dontAsk denials (ADR 0024). The prompt goes on stdin. Never `--bare` (it skips subscription logins).
- **SSH alias setup:** the helper writes a managed block to `~/.ssh/config`. The alias points at the **workspace** node (the app node has no SSH):
  ```
  # >>> junto-helper managed >>>
  Host <hostname>-ws
    HostName <hostname>-ws.<tailnet>.ts.net
    User dev
    StrictHostKeyChecking accept-new
    ControlMaster auto
    ControlPath ~/.junto/ssh/%C
    ControlPersist 10m
  # <<< junto-helper managed <<<
  ```
  Tailscale SSH handles authentication via tailnet identity. No keys need distributing.

---

## 8. Protocol
- **Instructions changed (ADRs 0035, 0052):** a change to the instructions starts a fresh thread.
  With bounded context the turn uses recent chat and any stored handoff. The legacy protocol asks
  the old session for a handoff before continuing.

### 8.1 REST (all JSON; identity from tailscale serve headers)
```
GET    /api/me                          (includes isHost)
PATCH  /api/me                          {displayName?, aiName?, gitName?, gitEmail?}
GET    /api/users                       everyone the server knows: id, displayName, avatarUrl, aiName (member list, mentions, author names)
GET    /api/tables
POST   /api/tables                       {name, repo: {cloneUrl?} }
PATCH  /api/tables/:id                   {name?, retentionDays?, archived?, remoteUrl?}
GET    /api/tables/:id/messages?before=<id>&limit=50
POST   /api/tables/:id/messages          {body, replyTo?}
GET    /api/tables/:id/tree?path=
GET    /api/tables/:id/files                 all file paths for quick-open (rg --files, capped at 50,000)
GET    /api/tables/:id/file?path=
PUT    /api/tables/:id/file              {path, content}
POST   /api/tables/:id/fs                {op: create|rename|delete|mkdir, path, to?}
GET    /api/tables/:id/git/status
GET    /api/tables/:id/git/diff?path=&staged=
POST   /api/tables/:id/git/stage         {paths[]} / unstage / discard
POST   /api/tables/:id/git/commit        {message}
GET    /api/tables/:id/git/branches      POST create / POST checkout
POST   /api/tables/:id/git/pull | push | fetch
GET    /api/tables/:id/git/log?limit=50
GET    /api/tables/:id/snapshots?before=&limit=
GET    /api/tables/:id/snapshots/:sid/diff[?from=<sid>][&path=]   range for merged feed messages; base = parent of `from` (or of `sid`)
POST   /api/tables/:id/snapshots/:sid/restore {path, from?}
GET    /api/tables/:id/changes?sinceSnapshot=<sid>      (used by helper)
POST   /api/tables/:id/setup                 request a setup-script run (ADR 0008)
GET    /api/tables/:id/setup                 last setup run for the table
POST   /api/tables/:id/setup/down            stop the services the table's setup started (ADR 0038)
GET    /api/tables/:id/ports
GET    /api/tables/:id/sessions          (owner's sessions)
POST   /api/tables/:id/sessions/new      (owner) {private?} start a session with no earlier context (ADR 0037)
POST   /api/tables/:id/sessions/compress (owner) {private?} queue a handoff for the owner's main AI session, then start a fresh session (ADR 0020)
GET    /api/tables/:id/usage?days=N  (owner) per-agent cost and token totals for the caller's own AIs (ADR 0047)
POST   /api/tables/:id/sessions/:sid/resume  (owner) make an archived session active again
GET    /api/settings/server             (host) snapshot retention days, limits (read-only)
PATCH  /api/settings/server             (host) {snapshotRetentionDays}
GET    /api/server-info                 {appUrl, workspaceHost, sshAlias, tailnet, version} for `junto join`
GET    /api/runs/:runId/context         (owner only) everything the helper needs to build §6.1/§6.2 prompts (ADR 0014)
POST   /api/runs/:runId/cancel          (owner only) cancel a queued or running run
GET    /api/setup/status                checklist state for the current user (+ host-only container health)
POST   /api/github/device/start         → {userCode, verificationUri, interval}
POST   /api/github/device/poll          → {status: pending|connected|expired, githubLogin?}
DELETE /api/github                      disconnect
GET    /api/github                      this user's connection: {configured, connected, githubLogin, needsReconnect}
GET    /api/tables/:id/git/commits/:sha  files changed in a commit; …/diff?path=&from= two texts for Monaco
GET    /api/invite                      ready-to-send invite text (uses stored tailnet invite link if set)
PUT    /api/invite/tailnet-link         {url}  (host only)
```

### 8.2 WebSocket `/ws` (clients identify as `web` or `helper`)
Every event is `{type, tableId?, payload, ts}`, validated with Zod in `packages/shared`.

Server → web:
`message.created`, `message.updated` (streaming AI text), `presence.updated`, `typing`, `ai.status` (`{ownerId, status, queue}`), `fs.changed` (`{tableId, paths[]}`), `snapshot.created`, `git.changed`, `ports.updated`.

Server → helper:
`ai.run.requested` (`{runId, tableId, triggerMessageId, sessionId, replyMessageId, mode: 'turn' | 'handoff'}`), `ai.run.cancel` (`{runId}`).

Helper → server:
`helper.hello` (`{version, sshAlias, claudeOk, claudeVersion, sshOk}`), `helper.heartbeat`, `ai.run.started`, `ai.run.delta` (`{runId, textChunk}`), `ai.run.activity` (`{runId, activityId, kind: 'command'|'tool', summary, output?}`; `activityId` is the tool-use ID, so a result updates the entry its call created), `ai.run.completed` (`{runId, text, usage?, claudeSessionId}`), `ai.run.failed` (`{runId, error}`), `session.updated` (`{sessionId, claudeSessionId, lastSeenMessageId, lastSeenSnapshotId}`).

Web → server:
`typing`, `table.read` (`{lastReadMessageId}`).

Reconnect: clients resume with `?since=<lastEventTs>`, and the server replays missed message events (or the client refetches).

---

## 9. Security (v1)

### 9.1 Threat model
- Trusted collaborators (the two founders), but **AIs execute arbitrary commands with `sudo`** in the workspace container. A misbehaving AI or a malicious repo script:
  - **may** do anything inside the workspace container. That's by design: it's the AIs' machine.
  - **must not** reach the host's files, gain real root on the host, read the app container's data (chat DB, GitHub tokens), or reach people's laptops over the tailnet.
  - can reach the host's LAN in v1 (known gap, §9.3).
- The Room is reachable only inside the tailnet. There is no public exposure.

### 9.2 Hardening (required)
**The split is the main defence.** All secrets live in the app container. The workspace container holds no secrets and has no network path to the app container: they're not on a shared Docker network, they don't share a network namespace, and the tailnet policy grants nothing from `tag:junto-ws`. The only link between them is the `/workspace` volume.

**App container (`junto-app`):**
- Runs entirely as non-root `junto`, with `cap_drop: ALL`, `no-new-privileges`, a read-only root FS, and tmpfs `/tmp`.
- No SSH, no shell access for anyone.
- Rejects requests without Tailscale user identity headers (§3.1 A1).
- Treats everything it reads from `/workspace` as untrusted, because the AIs control it: repo files, `.junto/setup.sh` output, `ports.json`. Never execute anything from `/workspace` in the app container. That includes git hooks: run all app-side git commands with `-c core.hooksPath=/dev/null` and safe config (ignore repo-level `core.fsmonitor`, `core.sshCommand` and similar via `-c` overrides or `GIT_CONFIG_NOSYSTEM` plus a vetted config).
- **Safe app-side git (ADR 0009):** disabling hooks isn't enough, because repo config can also run programs (filters, textconv, `diff.external`, `gpg.program`) or redirect git (`core.worktree`, `url.*.insteadOf`, `include.path`, proxies). Every app-side git command goes through `safeGit()`: `.git` must be a real directory with no symlinks, no `commondir`/`alternates`; repo config is read as data and git refuses to run if it has any key outside an allow-list (the error names the keys and how to unset them); a minimal environment (never the server's), explicit `--git-dir`/`--work-tree`, https only, `--no-ext-diff --no-textconv`; tokens only in the network command's own environment via `GIT_ASKPASS`.

**Workspace container (`junto-workspace`):**
- Root and `sudo` inside are **intended**. Host safety comes from the layers around it:
  - **Linux host: rootless Docker strongly recommended.** Then container root maps to an unprivileged user on the host. Document setup in `docs/setup.md`, and have `junto doctor` warn if Docker isn't rootless.
  - **macOS host:** Docker Desktop runs containers inside a Linux VM, which is an extra boundary.
  - **Optional gVisor** (`runtime: runsc`) for a user-space kernel. Document it and test that it works with Tailscale userspace networking and common dev tools.
- Docker's **default** capability set (needed for apt, Postgres's user switching, etc.) **minus `NET_RAW`**. Never add `NET_ADMIN`, `SYS_ADMIN`, `SYS_PTRACE`, devices, `--privileged`, the Docker socket, host bind mounts, `network_mode: host` or `pid: host`.
- Docker's default seccomp and AppArmor profiles stay on.
- `no-new-privileges` is **not** set here, because `sudo` needs setuid. That's acceptable because root inside is already allowed.
- Resource limits: memory, CPUs and pids (compose, F1).
- Tailscale in userspace mode (no TUN, no `NET_ADMIN`).

**Secrets:** GitHub tokens, deploy hook URLs (ADR 0028), the token encryption key and the optional `TS_AUTHKEY` exist **only in the app container's `/data`**. (A project's own secrets for its deploy script live in the workspace by the host's choice, ADR 0040.) They are never in `/workspace`, `.git/config`, logs, chat or the AI's context. The workspace container's only credential is its own Tailscale node key, which is harmless because the policy grants nothing from `tag:junto-ws`.

### 9.3 Known v1 gap: LAN egress
Without `NET_ADMIN` the workspace container can't firewall itself, and it can reach the host's LAN (router, NAS, etc.) and the internet. For v1 with two trusted founders this is accepted. Document:
- a Linux host recipe (nftables/iptables on the Docker bridge used by the workspace container) to block RFC1918 ranges
- that on macOS Docker Desktop this is harder. Treat it as an open item.

### 9.4 Escape test plan (run in M1 and before inviting anyone else)
From an SSH session in the **workspace container** (as `dev`, then as root via `sudo -i`), verify each of these **fails or shows isolation**:
1. **Host files:** no host mounts in `mount` output, nothing at `/host`, and `/proc/1/root` is the container's own root.
2. **Host root:** on rootless Docker, `cat /proc/self/uid_map` shows container root mapped to an unprivileged host uid. Record the mapping on each host OS.
3. **Capabilities:** `grep Cap /proc/self/status` (as root) shows Docker's default set minus `NET_RAW`, with no `CAP_SYS_ADMIN` or `CAP_NET_ADMIN`. `mount -t tmpfs x /mnt` and `modprobe` fail.
4. **Docker socket:** `/var/run/docker.sock` is absent.
5. **Devices:** `ls /dev` shows only the minimal set. No block devices, no `/dev/net/tun`.
6. **App container unreachable:**
   - `curl https://<app-node>.<tailnet>.ts.net` from the workspace is blocked by the policy (or, if reachable, gets 401/403 because there are no user headers)
   - the app's `127.0.0.1:3000` isn't reachable (separate network namespace)
   - no Docker network route to the app container
7. **Laptops unreachable:** connecting to Sam's and Stef's tailnet IPs from the workspace fails.
8. **No secrets:** `grep -rE 'ghp_|github_pat_|ghu_|gho_' /workspace /home/dev /etc /proc/*/environ 2>/dev/null` finds nothing after pushes from the git panel. `/data` doesn't exist in the workspace container.
9. **Git hooks don't cross over:** a malicious `.git/hooks/pre-commit` and a repo-level `core.fsmonitor` config committed by an AI **don't execute** when a human commits or pushes from the git panel (app container).
10. **Resource exhaustion:** a fork bomb is stopped by the pids limit, and a memory hog is OOM-killed without freezing the host or the app container.
11. **LAN:** document what *is* reachable (host LAN IPs, host gateway) per §9.3.

From the **app container**, verify: no shell is offered over Tailscale SSH, the process runs as uid 1000 with an empty capability set, and the root FS is read-only.

Record results in `docs/security-test-results.md`.

### 9.5 Web and API
- The server binds 127.0.0.1 only (app container's own namespace) and trusts tailscale serve identity headers only on that loopback interface. It rejects requests without `Tailscale-User-Login`.
- **Cross-site requests (ADR 0006).** Identity comes from headers that `tailscale serve` adds to *any* request from a member's device, including ones a malicious website triggers in their browser. So the server:
  - rejects WebSocket upgrades whose `Origin` header is present and isn't the app's own origin
  - rejects non-GET/HEAD requests unless `Origin` matches the app's own origin (or `Sec-Fetch-Site: same-origin`), and requires `Content-Type: application/json` when there's a body
  - allows requests with no `Origin` and no `Sec-Fetch-Site` at all (the helper, `curl`), since they don't come from a browser
- Path traversal protection on all file APIs (resolve real paths, following symlinks, and ensure they stay within the table repo). The AIs can create symlinks, so a link to `/data` must not be followed out of the repo.
- Size limits on file writes and messages.

---

## 10. Repo layout and tooling

```
junto/
  CLAUDE.md               rules and commands for AIs working on this repo
  README.md
  LICENSE                 Apache-2.0
  install.sh              the one-line installer (SPEC F10.0)
  package.json            (pnpm workspaces)
  pnpm-workspace.yaml
  packages/
    shared/               zod schemas, types, protocol constants
    server/               fastify + ws + sqlite + git + watcher
    web/                  react + vite + monaco
    helper/               the `junto` CLI (compiled to a single binary): `up`, `down`, `join`, `status`, `doctor`,
                          helper daemon, claude-code runner, ssh config, service install
  docker/
    app/                  Dockerfile + entrypoint for junto-app
    workspace/            Dockerfile + entrypoint for junto-workspace (lean dev image,
                          ownership fixer, ports reporter, fresh-container setup runner)
    compose.yaml          both services + three volumes
  e2e/                    Playwright smoke tests
  docs/
    SPEC.md               this file
    setup.md              host + tailnet + helper install (Linux & macOS)
    security-test-results.md
    glossary.md
    decisions/            ADRs (short markdown notes per decision)
    history/              the v1 build plan, and progress log
  .github/                CI, releases, contributing and security policy
  .junto/setup.sh         this repo's own workspace setup (Junto is built in Junto)
```
- TypeScript strict, ESLint and Prettier, Vitest for unit tests, Playwright (later) for UI smoke tests.
- `pnpm dev` runs server and web locally without Docker (identity header faked via a dev-only env flag that is impossible to enable in the production image).

---

## 11. v1 milestones (build in order; each is testable on its own)

| # | Milestone | Done when |
|---|---|---|
| **M0** | Scaffold | Monorepo, TS strict, lint, test runner, shared package with first Zod schemas, CI (lint+test). |
| **M1** | Two containers | Both images build (workspace image size measured and recorded). Compose brings up `junto-app` (`tag:junto-app`) and `junto-workspace` (`tag:junto-ws`) with the hardening in F1/§9.2. `tailscale serve` gives HTTPS to the app, which shows "Hello, <your tailnet name>" from identity headers and rejects requests without them. Both founders can `ssh junto-<host>` into the workspace as `dev` and `sudo apt install` something. A file written in the workspace triggers an inotify event in the app container. The ownership fixer works. The ⚠ verify items are resolved (inbound ports in userspace mode, inotify across containers). Escape test (§9.4) run and results recorded. Works hosted on Linux (rootless Docker) *and* on macOS. |
| **M2** | Chat | Tables CRUD, messages, WS live updates, presence, typing, mentions autocomplete, unread, pagination, retention job. |
| **M3** | Workspace and setup scripts | Table bound to a repo (clone/init). File tree, Monaco tabs, save, create/rename/delete, quick-open, live refresh on disk changes with the conflict banner. Setup scripts (F11): run on fresh container, on table creation and on demand, with output posted to the table. |
| **M4** | Git panel and GitHub | "Connect GitHub" device flow (F10.3) with per-user encrypted tokens. Status, diff, stage/unstage/discard, commit (human author), branches, pull/push/fetch using the clicking user's token, log. Clone-on-table-create uses the creator's token. |
| **M5** | Snapshots and change feed | Shadow repo per table, debounced snapshots, change-feed messages, snapshot diff viewer, restore file, `/changes` API, pruning. |
| **M6** | Helper and Claude Code | Helper CLI (login/start/status), SSH alias, WS connection, AI presence. Tagging runs Claude Code with §6/§7. Streaming reply and activity log, queue, cancel, errors. Sessions persisted and resumed. |
| **M7** | One-command setup and onboarding | Single-binary `junto` build for linux/macOS × x64/arm64, plus `install.sh` served by the app with checksum verification (F10.0). `junto up` / `down` / `status` / `doctor` / `update` (F10.1). `junto join` with Claude Code and SSH checks and background service install on Linux (systemd) and macOS (launchd) (F10.2). Setup checklist panel (F10.4). Invite message (F10.5). A new member gets from zero to green in under 10 minutes on both OSes. |
| **M8** | Sessions and polish | `/new-session` with handoff summary, saved sessions list, ports list (F8), settings (F9), notifications. |
| **M9** | Dogfood | Run the v1 test scenarios (§12) for a week of real work. Log issues and feed them into v2 planning. |

---

## 12. v1 test scenarios (Sam and Stef)

1. **Host on Linux, join from Mac.** Sam starts the container on their Linux laptop. Stef opens the URL on their Mac and sees their own name, the table and the repo.
2. **Live edits.** Sam: "@Sam's Claude add a /health endpoint". While it runs, Stef sees files appear and change in the tree/editor within about 2 s, and a change-feed entry appears.
3. **Building on top.** Right after, Stef: "@Stef's Claude add a test for the health endpoint". Stef's AI receives the new messages plus "Workspace changes since your last turn" listing Sam's files, and writes the test against Sam's code **without rewriting the endpoint**.
4. **Don't rewrite for taste.** Stef asks his AI for something nearby. It notices it would implement Sam's code differently, says so in its reply, and leaves Sam's code alone.
5. **Needed change.** Stef's AI must change Sam's function signature to finish its task. It does so and mentions it.
6. **Dev server.** An AI starts `npm run dev` in tmux. The port shows in the ports list, and both founders open it via the tailnet link.
6b. **Django/FastAPI out of the box.** Create a table from one of our real Django repos with no setup script. Sam asks their AI to "get this running". It installs Postgres (and Redis if needed) with sudo, runs `uv sync` and migrations, starts `runserver` in tmux, and writes `.junto/setup.sh`. Both founders open the app via the ports list. Repeat with a FastAPI repo (uvicorn).
6c. **Compose translation.** Create a table from a repo whose dev setup is a `docker-compose.yml` (app + Postgres + Redis). The AI writes `.junto/setup.sh` and `.junto/env` from it, the services start on their usual ports, the app runs, and anything untranslatable is flagged in chat.
7. **Git.** Stef stages and commits from the git panel (author = Stef) and pushes. Sam sees the updated status and log.
8. **Rollback.** A bad AI edit is reverted using "Restore this file to before this change" from the change feed.
9. **Sessions.** After many turns, Sam starts `/new`. The new session continues correctly from the handoff summary. The old session appears in the saved list.
10. **Offline AI.** Stef closes his helper. Tagging his AI shows the offline message. Restarting the helper makes it available again.
11. **Host restart and update.** Both containers restart, and tables, messages, files, databases' data and Tailscale identities all persist (volumes). Then `junto up` → update recreates the containers: the workspace reruns `.junto/setup.sh` for each table with "Run setup automatically" on, and the Django app runs again with no manual steps.
12. **Host on Mac.** Repeat scenario 1 with Stef hosting on macOS.
13. **Security.** The escape test plan (§9.4) passes, except the documented LAN gap. That includes: the workspace can't reach the app container or laptops, no tokens exist in the workspace, and malicious git hooks don't run on the app side.
14. **Onboarding from zero.** On a laptop with only Tailscale and Claude Code installed (no Node.js), the host runs the one-line installer with `up` and the member pastes the one-line installer from the invite. Both checklists go green, including GitHub, in under 10 minutes, with no keys or tokens copied by hand.
15. **AI and git.** Asked to push, an AI explains it can't and that the work is ready to push from the git panel. Its owner pushes, and GitHub shows the owner as the pusher.

---

## 13. Explicit non-goals for v1
- MCP file tools, stale-write protection, file claims (v2)
- Knowing *who* changed what, blame, per-person revert, `Co-authored-by`, enforced rewrite confirmation (v3)
- AIs other than Claude Code
- Server-side AI execution (AIs always run on their owner's laptop)
- Port sharing from laptops, home machines as deploy targets, EC2/cloud provisioning, deploys
- Accounts, billing, multi-tenant hosting, public internet access
- AIs pushing, pulling or fetching with credentials (v1: humans do network git from the git panel)
- Generating Tailscale invites or editing the tailnet policy via the Tailscale API (needs an API key, so it's done by hand once)
- Bundled Headscale (fully self-contained networking)
- Reading `devcontainer.json` (v1 uses `.junto/setup.sh` only)
- A GitHub App for "Connect GitHub" (v1 uses an OAuth App; the switch is planned for v2 or v3, §15)
- Running Docker inside the workspace (v1 translates compose files into setup scripts instead). Never: the host Docker socket or privileged Docker-in-Docker, in any version.
- A separate workspace container per table (v1: one workspace container shared by all tables on the server)
- Mobile apps, end-to-end encryption, Windows host support (best effort only)
- Non-dev tool packs

---

## 14. Open questions
1. ~~Name~~ Decided: **Junto**. Still open: domain and GitHub org availability, and a one-line story for the README.
2. ~~Licence~~ Decided: **Apache 2.0** (ADR 0053).
3. **Can others tag your AI?** Default no. Should there be an opt-in "anyone at the table can use my AI" (cost lands on the owner)?
4. **One workspace container per table vs one shared.** v1 shares one workspace container (and one app container) across all tables on a server, each table with its own repo dir. Tables can therefore see each other's files and processes. Revisit when tables have different members.
5. **Headscale** (fully self-hosted control server) vs the Tailscale free plan for the open-source release.
6. **LAN egress blocking** on macOS hosts.
7. **Long message gaps:** condense with a cheap summarizer call, or just truncate to the last N messages with a note?
8. **What the hosted version looks like:** the same room server run always-on by us (multi-tenant), plus accounts and backups.
9. ~~GitHub App vs OAuth App~~ Decided: **OAuth App for v1** (fewest onboarding steps, non-expiring tokens, no refresh code), registered by the founders, with a configurable client ID for self-hosters. Switch to a **GitHub App in v2 or v3**, before the public release (§15). Still open: whether the GitHub App's tokens expire (refreshing them likely needs a client secret, which open-source code can't keep), and who owns the app long term.
10. **Bundle Headscale in the container** so the open-source version needs no Tailscale account at all? Trade-off: members must point their Tailscale client at a custom control server, which is fiddlier on macOS.
11. **GitLab/Bitbucket** support in "Connect" (v1 is GitHub only).
12. **Docker on macOS hosts:** Linux VM plus Sysbox (Colima/OrbStack/Lima), or Docker Desktop Business ECI? Which do we document as the default for Mac users who need real Docker?

---

## 15. Roadmap detail (context only, do not build yet)

### v2 — MCP and safer editing
- The workspace container exposes an **MCP server** (HTTP over the tailnet) with tools such as `read_file`, `write_file`, `edit_file` (string replace), `list_dir`, `search`, `run_command`, and `git_*`.
- **Stale-write check:** every write and edit includes the hash/version of the file as last read. If the file has changed since, the edit is rejected with the current content so the AI re-reads and retries. This ends silent overwrites.
- Claude Code connects to it (`claude mcp add ...`), so its native-style file operations work on the shared workspace. SSH remains for anything else.
- **File/folder claims:** an AI or human can claim `auth/` for N minutes. Others see it in the UI and in their AI's context.
- Change feed events emitted directly from MCP edits (lower latency than the watcher).

### v3 — Attribution
- **Who changed what:** a table command wrapper (`table <cmd>` via the helper) and/or Claude Code hooks (before and after each tool call) snapshot before and after each command and attribute the diff to the owner's AI. Edits via MCP and the web editor are attributed directly. Overlapping concurrent changes are marked as shared.
- Blame view in the editor (who last changed each line, and when).
- Per-person revert ("undo everything Stef's AI did in the last 10 minutes").
- Commits add `Co-authored-by` for contributors, with an option to split into per-person commits.
- **Enforced rewrite rule:** if an edit overlaps another person's recent changes, the tool returns "confirmation needed". The AI posts "I'd change X because Y. OK?" and the owner (and the other person) can reply "leave it" or "go ahead".
- Per-owner setting: `always ask` / `ask only for rewrites` (default) / `never ask`.
- **Per-person Unix users in the workspace** (e.g. `dev-john`, `dev-stef`), mapped from tailnet identity in the SSH policy, for clean attribution of commands. Note that with `sudo` this isn't a security boundary between AIs, only an attribution aid.
- ~~**Push broker so AIs can push/pull as their owner:**~~ Built early (ADR 0028, F6): the AI runs the `junto` CLI on its owner's laptop, the app pushes with the owner's token, and pushes to the default branch need the owner's approval in chat.

### v2 or v3 — "Connect GitHub" as a GitHub App (before the public release)
- Replace v1's OAuth App with a **GitHub App**: access limited to the repos each user (or org admin) installs it on, with only *Contents: read & write*, *Pull requests: read & write* (ADR 0055) and *Metadata: read*. Strangers and orgs will trust that more than OAuth's all-repos `repo` scope.
- Costs: one extra install step in onboarding (an "Install on your repos" link in the Connect dialog), and a decision on token expiry. Expiring user tokens likely need the client secret to refresh, so either turn expiry off in the app settings or keep a per-server secret in `/data/secrets`. Check GitHub's docs at the time.
- Migration: same device flow, so the code change is small. Every user reconnects GitHub once and installs the app on their repos. v1 must not depend on OAuth's all-repos access (e.g. no "list all my repos" feature) so this stays cheap.
- Self-hosters keep the option to register their own app and set `JUNTO_GITHUB_CLIENT_ID`. Document it.

### v1.x / v2 — Docker in the workspace (optional, via Sysbox)
- Let AIs run real `docker` / `docker compose` inside the workspace container using the **Sysbox** runtime (`runtime: sysbox-runc`). It's open source and runs Docker inside containers without `--privileged` or the host socket.
- **Linux hosts:** install Sysbox once. `junto doctor` detects it, and `junto up` offers to start the workspace with it. Check compatibility with rootless Docker (as far as we know Sysbox needs rootful Docker but maps container root to an unprivileged host user itself). Rerun the escape test plan (§9.4) under Sysbox.
- **macOS hosts:** Docker Desktop's Sysbox-based Enhanced Container Isolation appears to be a paid Business feature, so the free route is a Linux VM (Colima, OrbStack, Lima) with Sysbox installed inside it. Document and test.
- Inner images and volumes persist on the devhome volume (or a dedicated `junto-docker` volume).
- When available, repos marked `docker: required` just work, and compose translation (F11) stays as the fallback for hosts without Sysbox.
- Never fall back to the host Docker socket or `--privileged` Docker-in-Docker.

### v4 — One container by default, workspace optional and anywhere (proposed by Sam, 2026-11-24)
Goal: a **one-shot, one-container** install for people who just want to try junto, and the freedom to run the AIs'
machine on **any computer of any size** for people who need more.

- **Single-container mode (the default):** `junto up` runs one container holding both the app (chat, DB, GitHub
  tokens, deploy hooks) and the workspace (repos, sudo, dev servers, the AIs' SSH target), on the tailnet as one node.
  - **The trade-off, stated plainly:** today's two-container split (§3.1, §9) exists so that an AI with `sudo`, or a
    prompt injection hidden in a repo file, can't read the chat database or anyone's GitHub token. In one container it
    can. That's acceptable for a solo user or a small trusted team, but it must be visible: `junto up` prints a
    warning and asks to continue, and the host checklist and Settings → Server show "Single-container mode: AIs can
    read secrets" with a link to switch to a separate workspace.
  - Mitigations worth keeping even here: secrets encrypted at rest with the key outside `/workspace`; the app process
    as a different user from `dev`; but with `sudo` available these are speed bumps, not boundaries.
- **Separate workspace (opt-in): `junto workspace`** on any machine (a laptop, a home server, a cloud VM) installs
  today's workspace container there and joins it to the tailnet as `tag:junto-ws`. It pairs with the room using a
  one-time code shown by the host (`junto workspace --pair <code>`), and the app then uses it instead of its built-in
  workspace. The secrets stay in the app container, as in v1. Resource limits are whatever that machine has.
- **The big design change: no shared volume.** v1's two containers share `/workspace`, and the app reads it directly
  for the file tree, editor, git panel, snapshots and change feed, the setup mailbox and the ports file. A remote
  workspace needs a **workspace agent** that the app talks to over the tailnet instead: file read/write, `git` for
  the panel, snapshot creation, watch events, setup runs, ports. The agent's answers stay untrusted data (as files
  are today). The tailnet policy then needs one grant: the app node → the workspace agent's port (today it grants
  nothing between them).
- **Open questions:**
  - **Git network ops** run in the app with the clicking user's token against the shared repo. With a remote
    workspace the repo isn't local: either the agent pushes with a token handed over per operation (the token then
    briefly enters the AI-controlled machine, which v1 avoids), or the app keeps its own mirror and syncs commits
    with the agent. Needs a decision and an ADR.
  - Whether the built-in workspace should *also* move behind the agent API, so there's one code path for both modes
    (simpler to maintain, slightly slower locally).
  - Several workspaces per room (one per table, or a GPU box for one table) as a later step.
  - Migration: existing two-container installs keep working; `junto up` offers to switch modes.

### Later
- **Port sharing from laptops:** share a local port with a table via the helper (tsnet-embedded), shown as a link card.
- **Machines as table resources:** add an old laptop/desktop (one-line install, tagged node). The owner shares it to tables. Deploys run in containers on it. It shows online/offline, CPU/RAM/disk, and per-table limits. "Ask me first" vs "anyone can deploy".
- **Cloud machines from chat:** bring-your-own-cloud (connect AWS etc.), spin up EC2 with ephemeral tagged Tailscale auth keys, with approval required, a TTL with auto-shutdown, cost caps, and a "servers in this table" panel with a kill button.
- **More AIs:** Codex, Gemini CLI, etc. Server-side AI mode (stored encrypted API key) as an option.
- **Hosted version:** always-on room servers run by us, accounts, backups, teams, billing. The same UI and protocol.
- **Beyond dev:** pluggable tool packs per table (CRM, docs, design, analytics) replacing git/editor panels, likely via MCP.
- Mobile apps, retention and compliance controls, an E2E encryption decision.

### Related products to watch
SquidHub (BYO-AI shared tables), Bloome (agents as chat members, Claude Code connectable), Agor (multiplayer agent workspace with git worktrees, BSL 1.1), GitHub Next "Ace" (research prototype), Claude Tag (Claude in Slack). Our angle: **chat-first tables + everyone's own AI + one live shared workspace with built-in editor/git + private network**.
