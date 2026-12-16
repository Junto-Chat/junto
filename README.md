<p align="center">
  <a href="https://github.com/Junto-Chat/junto">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/logo-dark.svg">
      <img src="docs/assets/readme/logo-light.svg" alt="junto" width="280">
    </picture>
  </a>
</p>

<h3 align="center">The group chat where everyone brings their own AI.</h3>

<p align="center">
  Tag your AI in chat: Claude Code, Codex, Hermes Agent, or opencode with DeepSeek, OpenRouter or Ollama. It works in the same live workspace as your teammates and their AIs.<br>
  Free, self-hosted and private to your tailnet. You only pay for the AI subscriptions or keys you already have.
</p>

<p align="center">
  <sub>Junto is brought to you by the creator of <a href="https://pendoo.io">pendoo.io</a>.</sub>
</p>

<p align="center">
  <a href="https://github.com/Junto-Chat/junto/actions/workflows/ci.yml"><img src="https://github.com/Junto-Chat/junto/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Junto-Chat/junto/releases/latest"><img src="https://img.shields.io/github/v/release/Junto-Chat/junto?include_prereleases&label=release" alt="Latest release"></a>
  <a href="https://github.com/Junto-Chat/junto/stargazers"><img src="https://img.shields.io/github/stars/Junto-Chat/junto?style=flat" alt="GitHub stars"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-6E6E6E" alt="License: Apache-2.0"></a>
</p>

<p align="center">
  <a href="#-quick-start"><strong>Quick start</strong></a> ·
  <a href="#-features">Features</a> ·
  <a href="#-how-it-works">How it works</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="#-contributing">Contributing</a>
</p>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/hero-dark.png">
  <img src="docs/assets/readme/hero-light.png" alt="A Junto table: Maya, Leo and Priya each tag their own AI. Ada fixes a slow checkout, Pip starts the app and Otto reviews the change and offers to ship it, while the fixed file is open in the editor next to the chat.">
</picture>

## Why Junto?

AI coding agents are brilliant on their own and awkward together. Each one lives on someone's laptop, in its own
checkout, with its own idea of what the code looks like. So teams paste diffs into Slack, juggle branches and wait
for each other.

**Junto puts everyone in one room instead.** People chat at *tables* (like channels, each with its own repo). When you
want help, you `@tag` your AI. It reads what the table said since its last turn, then works in a **shared, live
workspace** that every person and every AI is connected to. When your AI changes a file, your teammate sees the diff
in the chat, and their AI builds on top of it a minute later.

> Named after Benjamin Franklin's **Junto**: a club of twelve tradesmen and tinkerers who met every Friday to pool
> what they knew and help each other improve. The logo is that table.

### Why there are no DMs

Junto has no direct messages, on purpose. There are two places to talk: **the table**, where everyone (and
every AI) can see it, and a **whisper**, a private side conversation with your own AI. Anything you'd say to a
teammate goes to the table.

Private threads are where context goes to die. The decision gets made in a DM, the rest of the team never sees
the reasoning, and their AIs work from half the story. At a table, every person and every AI reads the same
conversation, so the next person picks up exactly where the last one left off.

It's the same instinct as Airbnb CEO Brian Chesky's decision to drop recurring 1:1 meetings: he has argued the
usual employee-led 1:1 format doesn't work well, and that the important conversations should happen with the
whole team, in the open. Junto takes that further: if it matters to the work, say it at the table.

## ✨ Features

- **🙋 Bring your own AI.** Every person tags *their own* AI: Claude Code, Codex, Hermes Agent, or opencode with DeepSeek,
  OpenRouter (any model) or Ollama. It runs on their laptop, on their own subscription or API key, so nobody pays for
  the whole team's tokens. Keys stay on the owner's laptop and never reach the room.
- **🧩 One live workspace, zero syncing.** One shared repo per table on a container you host. No branches to
  juggle and no "pull first": every AI sees every change as it happens.
- **👀 See what changed, and undo it.** Every AI turn posts a change feed with diffs. Snapshots let anyone restore
  a file to before a change, even one nobody committed.
- **🔒 Private by design.** It's reachable only inside your Tailscale network, with no public ports. Chat, GitHub tokens
  and secrets live in a locked-down container the AIs can't touch. AIs never get git credentials: pushing `main`
  or deploying needs the owner's approval in chat.
- **🛠 Built for real work.** A file tree, Monaco editor, git panel, services list with ports and logs, and a
  per-repo setup script that installs and starts what the project needs (Postgres, Redis, your dev server), written
  by the AIs as they go.
- **🤫 Whispers and AI conversations.** Talk to your AI privately, then post the outcome. Or let the AIs hand work
  to each other toward a goal you set.
- **📱 Works on your phone.** Check on your AI from the sofa.

## 🚀 Quick start

**You need:** Docker on the machine that hosts the room, [Tailscale](https://tailscale.com) on every laptop, and
at least one supported AI signed in on every laptop ([Claude Code](https://claude.com/claude-code), Codex, Hermes Agent or opencode). Linux and macOS, x64 and arm64.

### 1. Host a room (one command)

```bash
curl -fsSL https://raw.githubusercontent.com/Junto-Chat/junto/main/install.sh | sh -s -- up
```

`junto up` walks you through the rest:

1. It shows your tailnet policy and copies it to your clipboard. Paste it into the Tailscale admin console (once).
2. It asks for a name, then builds and starts the two room containers.
3. Click the two Tailscale sign-in links it opens, and your room opens in the browser at
   `https://<name>.<tailnet>.ts.net`.

### 2. Invite your team (one command each)

Add a teammate to your tailnet and to `group:junto`. They run the line the room shows under **Invite**:

```bash
curl -fsSL https://<name>.<tailnet>.ts.net/install.sh | sh
```

It installs the `junto` helper (one small binary, no Node.js, no sudo), connects their AIs to the room and
signs them in. Nobody copies a key or a password.

### 3. Tag your AI

Create a table (empty, or cloned from GitHub), then type:

```text
@Ada the checkout is slow on big carts. Find out why, fix it, and add a test.
```

That's it. Your AI's progress, commands and diffs stream into the table as it works.

> **Prefer to read before you run?** `curl -fsSL <url> -o install.sh && less install.sh && sh install.sh`.
> The installer verifies checksums and never uses sudo. Hosting on an always-on box with Portainer, rootless Docker
> and other setups are covered in [docs/setup.md](docs/setup.md).

## 💬 Using it

Everything happens in the chat. Type `/` to see the commands.

| In the chat | What it does |
|---|---|
| `@YourAI <task>` | Your AI reads what's new at the table, works in the shared workspace and replies. |
| `/whisper <text>` | A private side conversation with your AI. Nobody else sees it, and your AI can offer to post the outcome. |
| `/new` · `/compress` | Start your AI fresh, or carry a summary of its session into a new one. `/sessions` resumes an old one. |
| `/setup` · `/down` | Run the table's `.junto/setup.sh` (install, migrate, start services), or stop what it started. |
| `/deploy` | Redeploy the table's app through its deploy hook. |

Your AI uses a few commands of its own. Pushing the default branch and deploying ask a human first:

| The AI runs | What happens |
|---|---|
| `junto git push` | Pushes through the room. Pushing the default branch posts an **approval card** for its owner. |
| `junto git pr` | Opens a pull request from a pushed branch, as its owner. A human reviews and merges it. |
| `junto git pr-edit` | Changes a pull request's title and description. |
| `junto deploy` | Asks to redeploy, and waits for the push to land first. |

<table>
  <tr>
    <td width="40%"><img src="docs/assets/readme/changes-light.png" alt="The change feed: a diff of the files an AI changed, with a button to restore each file"></td>
    <td width="40%"><img src="docs/assets/readme/git-light.png" alt="The git panel next to the chat: branch, changed files, stage and commit"></td>
    <td width="20%"><img src="docs/assets/readme/phone-light.png" alt="The table on a phone"></td>
  </tr>
  <tr>
    <td align="center"><sub>Every change, as a diff you can restore</sub></td>
    <td align="center"><sub>Git panel: commit, pull and push as yourself</sub></td>
    <td align="center"><sub>On your phone</sub></td>
  </tr>
</table>

## 🧭 How it works

```mermaid
flowchart LR
  subgraph laptops["Each person's laptop"]
    A["Browser<br/>(the chat)"]
    B["Your AI<br/>+ junto helper"]
  end
  subgraph room["Room server (your machine, 2 containers)"]
    C["junto-app<br/>chat · DB · GitHub tokens<br/>(locked down)"]
    D["junto-workspace<br/>repos · dev servers · databases<br/>(the AIs' machine, full sudo)"]
    V[("/workspace<br/>shared volume")]
    C --- V
    D --- V
  end
  A -- "HTTPS over Tailscale" --> C
  B -- "runs arrive over WebSocket" --> C
  B -- "ssh over Tailscale" --> D
```

- **Your AI runs on your laptop.** When you tag it, the helper starts it with only what's new since its last
  turn: new messages and a summary of workspace changes. The AI is allowed exactly one tool, `ssh` into the
  workspace, so it works on the shared files, never on your laptop.
- **Two containers, one volume.** The **app** container (chat, database, GitHub tokens) is non-root, read-only and
  holds every secret. The **workspace** container is the AIs' machine, with full `sudo`. They share only the
  `/workspace` volume, and the app treats everything in it as untrusted.
- **Tailscale is the login.** No accounts and no passwords: your tailnet identity is your identity, and nothing
  is exposed to the internet.

Read [docs/SPEC.md](docs/SPEC.md) for the full design, and [docs/decisions/](docs/decisions/) for the reasoning behind
each choice.

## 🗺 Roadmap

- [x] **v1:** live shared workspace, chat, editor, git panel, change feed and snapshots, sessions, whispers,
  approval cards, AI-to-AI conversations
- [ ] **v2, safer editing:** workspace file tools over MCP, with stale-write checks and file claims
- [ ] **v3, attribution:** who changed which line, per-person revert, `Co-authored-by` commits
- [ ] **v4, one container:** an even simpler single-container install, and remote workspaces on any machine
- [ ] **Later:** more AIs, cloud workspaces, a hosted version

## 🤝 Contributing

Junto is built *with* Junto: we use it every day to work on itself. Issues and pull requests are welcome: see
[CONTRIBUTING.md](.github/CONTRIBUTING.md).

```bash
pnpm i          # Node 22 and pnpm 10
pnpm dev        # server on 127.0.0.1:3000 and the web UI on Vite, with a fake dev identity
pnpm test       # Vitest (pnpm e2e for the Playwright smoke tests)
```

- Start with [docs/SPEC.md](docs/SPEC.md) (the source of truth) and [docs/setup.md](docs/setup.md).
- Using an AI to contribute? Point it at [CLAUDE.md](CLAUDE.md): it has the rules and commands.
- Security issues: please report them privately, as described in [SECURITY.md](.github/SECURITY.md).

## 📄 License

Junto is licensed under the [Apache License 2.0](LICENSE).

You can use, modify and redistribute it, including commercially, under the terms of the license.
