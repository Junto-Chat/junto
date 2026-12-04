# 0040 — Deploy by script, with the project's secrets in `.junto/*.env`

**Status:** Accepted (2026-11-26, from Sam)

## Context
The deploy hook (ADR 0028) suits Portainer-style webhooks, but many teams deploy with a script: ssh into a
server, call a few services, run tests first. A script needs credentials. Sam chose to run it in the workspace
rather than add a third container: two containers are already plenty.

## Decision
1. **Per table, host only:** deploy with **a webhook** (as before) or **a script** (`tables.deploy_mode`,
   `deploy_script`, default `.junto/deploy.sh`, a plain repo-relative path). The webhook URL is kept while a
   script is used.
2. **Same triggers:** `/deploy` runs now; an AI's `junto deploy` posts an approval card for its owner, held
   until a pending push lands.
3. **What runs:** the app resolves the default branch's latest commit and checks the script is in it, then drops
   a `deploy` job (commit, branch, script) in the setup mailbox (ADR 0008). The runner, as `dev`, checks the
   commit out in a reused worktree `~/.junto-deploys/<table>` and runs the script there. The live folder's
   uncommitted edits never ship. A 30-minute timeout; output and ✅/❌ in the chat like a setup run. Deploys are
   never dropped from the runner's queue.
4. **Secrets:** every script run (setup, deploy, teardown) loads `.junto/env` (committed defaults), then
   `.junto/.env` (shared secrets), then `.junto/<script>.env`. The runner adds `/.junto/.env` and
   `/.junto/*.env` to the repo's `.git/info/exclude` (as `dev`), and snapshots exclude them, so they can't be
   committed by accident or reach the change feed, the chat or an AI's context.

## Consequences
The script's credentials are on the AIs' machine. Any AI (or a prompt injection it reads) can read them and run
the deploy itself, so for script deploys the approval card is a courtesy, not a gate. The settings say so; teams
that need a hard gate use a webhook. A third, AI-unreachable deploy container remains the upgrade path.
