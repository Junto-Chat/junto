# 0028 — AI git broker and per-table deploy hook

**Status:** Accepted (2026-11-24, requested by Sam; brings the §15 "push broker" forward from v3)

## Context
AIs can use local git in the workspace (branches, worktrees, merges, commits) but have no network credentials, so
every fetch/pull/push and every redeploy needed a human in the git panel or a terminal. Putting a GitHub token in
the workspace would let every AI, and any prompt injection in a repo file, push as that person (SPEC §9).

## Decision
**Channel.** The AI runs `junto git fetch|pull|push [<branch>]` or `junto deploy` **on its owner's laptop**, not
over ssh. The PreToolUse guard allows exactly these shapes (branch names: `[A-Za-z0-9._/-]`, no `..`, no leading
`-`). The `junto` CLI calls the app over the tailnet, where `tailscale serve` identifies the owner, so the request
is authenticated as the AI's owner without any token. The app ties it to that owner's running AI turn
(`runs.runningFor`), which gives the table; with no running turn the request is refused. Nothing the workspace
writes is trusted for identity.

**Operations** (in the app container, `safeGit`, the owner's own GitHub token, the table's DB remote):
- `fetch`, `pull`: as the git panel (pull = fetch + `--ff-only`, ADR 0011). Immediate.
- `push <branch>` where branch ≠ the table's default branch: pushes `refs/heads/<branch>`. Immediate.
- `push` of the default branch: posts an **approval card**; only the AI's owner can approve. Then the app pushes.
- `deploy`: posts an approval card for the owner; on approval the app POSTs the table's deploy hook.
Every operation posts a system message, so the table sees what happened and on whose account.

**Ordering (2026-11-24).** A `junto deploy` while a push to the default branch is pending or running is
*queued*: no card until that push succeeds, then the deploy card appears; if the push is declined or fails,
the deploy is dropped with a note. So nobody can approve a deploy of code that isn't on GitHub yet.

**The AI hears outcomes.** Cards change in place, so they aren't new messages. The run context adds this
table's cards decided since the start of the AI's previous turn, so it knows how its requests ended.

**Deploy hook.** Per table, set by the host in Table settings: a URL (POSTed, no body, 20 s timeout) and a
"skip TLS verification" flag. Stored encrypted with the token key in `/data`; the URL is never sent to clients,
the workspace or the AI. Tables without a hook have no deploy feature. Humans can also deploy with `/deploy`.

## Consequences
- AIs can work on branches and push them without a human; `main` and deploys still need one click from the owner.
- Pushes show the owner as the pusher on GitHub, as with the panel.
- The guard now allows a few local commands. They take no free-form input that reaches a shell.
- The app container must reach the deploy URL. MagicDNS names may not resolve inside containers; use the IP
  (with "skip TLS verification", since the certificate won't match).
