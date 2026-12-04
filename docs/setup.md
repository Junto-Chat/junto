# Setup

How to run Junto: tailnet preparation, hosting on Linux and macOS, and joining as a member.
Note every Linux/macOS difference here. (`junto up` automates most of this in M7; until then it's manual.)

## Development (no Docker)
- Node 22.12+ and pnpm 10 (`corepack enable`, or `npm i -g pnpm@10` if corepack isn't available, e.g. Arch's `nodejs` package).
- `pnpm i`, then `pnpm dev`: server on 127.0.0.1:3000, web on Vite's port with `/api` and `/ws` proxied.
- Dev identity: you're `john@example.com` by default (`JUNTO_DEV_FAKE_IDENTITY` overrides it). Open
  `/api/dev/as/stef@example.com` in a second browser (or private window) to be Stef there. This only exists in
  `src/dev/`, which is never built into the image (ADR 0006).

## Tailnet (once, by the host)
1. Tailscale admin console → **DNS**: turn on **MagicDNS** and **HTTPS Certificates**. Note your tailnet DNS name
   (`tailXXXX.ts.net`).
2. **Access controls**: apply `docker/tailnet-policy.hujson` (`junto up` prints it with your login filled in and copies
   it to the clipboard). You (the host) must be an admin, because both tags are owned by `autogroup:admin`.
   | Your policy file | What to do |
   |---|---|
   | Still the default | Replace the whole file with Junto's. |
   | Has your own rules | Add each block to the **end** of the matching section, as labelled: `groups`, `tagOwners`, `grants`, `ssh` (create a section if it's missing). Skip the blocks marked *fresh tailnet only*. Leave everything else (`nodeAttrs`, `tests`, …) alone. |

   ⛔ Delete the default allow-all rule (`{"action": "accept", "src": ["*"], "dst": ["*:*"]}`) if it's still there:
   its `*` includes the workspace container, which would then reach every laptop. Never add a `tag:junto-*` tag to
   `nodeAttrs` (e.g. Funnel), and never put the containers under another tag that has grants.
3. **Users**: invite your teammate to the tailnet, then add their tailnet login to `group:junto` in the policy (ADR
   0022). Only people in `group:junto` can reach the Room, so other people on a shared tailnet can't.
   (Sharing nodes into another tailnet isn't tested in v1.)
4. On a fresh tailnet, the first `tailscale serve` may print a one-time "enable Serve" link in the app container's
   logs. Open it if it appears. _(⚠ M1: record exactly what a fresh tailnet asks for.)_

## GitHub OAuth App (ADR 0010)
The founders' "Junto" OAuth App is registered (2026-11-23) and its client ID is the built-in default
(`DEFAULT_GITHUB_CLIENT_ID` in `packages/server/src/config.ts`). Nothing to set up for the founders' tables.

Self-hosters register their own:
1. GitHub → Settings → Developer settings → OAuth Apps → New OAuth App (under the org that will own it).
   Homepage/callback URLs can be the project's GitHub URL: device flow doesn't use them.
2. Tick **Enable Device Flow**. No client secret is needed or used anywhere.
3. Put the **Client ID** in `~/.junto/.env` as `JUNTO_GITHUB_CLIENT_ID=…` (room env, ADR 0021) and run `junto up` →
   restart; for `pnpm dev`, in `packages/server/.env.dev`.

Then, for everyone:
4. If the org restricts OAuth app access, an org owner approves the app (org Settings → Third-party access), or
   clicks **Grant** on the first approval screen; otherwise pushes to the org's private repos fail.
5. Each person then clicks **Connect GitHub** in the sidebar and approves the code on github.com.
6. In each table, set the **GitHub remote** in table settings (tables cloned from GitHub have it already). Push,
   pull and fetch use that URL, never the one in `.git/config`.

## Hosting with `junto up`
```bash
curl -fsSL https://raw.githubusercontent.com/Junto-Chat/junto/main/install.sh | sh -s -- up
# while the repo is private, from a checkout instead:
junto up --source /path/to/junto
```
`junto up` checks Docker (and recommends rootless on Linux) and Tailscale, shows the tailnet policy once (copied to
your clipboard), asks for a hostname, builds both images, starts them, opens the two Tailscale sign-in links one
after the other, and opens the Room. Rerunning it offers start / restart / update / status. **Update** rebuilds the
images and recreates the containers but never removes the three volumes. Also: `junto down` (stop, keep
everything), `junto status`, `junto doctor` (every check with a fix).

Settings live in `~/.junto/.env`. `junto up` rewrites `JUNTO_HOSTNAME` and `JUNTO_HOST_LOGIN` on every start and
update, and keeps anything else you add there: `JUNTO_WS_MEM`, `JUNTO_WS_CPUS`, `JUNTO_WATCH_POLL=1` (ADR 0003
fallback), `JUNTO_GITHUB_CLIENT_ID` (your own OAuth App). Run `junto up` → restart after editing it. The list of keys
is `packages/shared/src/room-env.ts` (ADR 0021).

To read the installer before running it: `curl -fsSL <url> -o install.sh && less install.sh && sh install.sh`.
It never uses sudo: the binary goes to `~/.local/bin/junto`, and it adds that folder to your shell profile once.

## Hosting with Portainer (always-on machine)
SPEC §2 allows a spare or always-on machine. Portainer replaces `junto up` there.
1. **Stacks → Add stack → Repository**: `https://github.com/Junto-Chat/junto`, a fine-grained read-only PAT while the repo
   is private, reference `refs/heads/main`, compose path `docker/compose.yaml`.
   - The environment must be a **standalone Docker** environment, not Swarm (Swarm ignores `build:`,
     `container_name` and the limits).
2. Environment variables (room env, ADR 0021):
   - `JUNTO_HOSTNAME`
   - `JUNTO_HOST_LOGIN` (required: the app refuses to start without it)
   - optional: `JUNTO_WS_MEM`, `JUNTO_WS_CPUS`, `JUNTO_WATCH_POLL`
3. Deploy, then open each container's logs (`junto-app`, then `junto-workspace`) for its Tailscale sign-in URL.
   This is needed once; the login is kept on the volumes.
4. Apply the tailnet policy (above) and check the two machines and their tags.

**Updating (deploying new code):**
1. Push to `main`.
2. In Portainer, open the stack and click **Pull and redeploy**. Leave *Re-pull image* off: the images are built
   locally, not pulled from a registry.
   - Compose rebuilds both images (`pull_policy: build`), which is quick when little changed, and recreates the
     containers. The volumes are kept, and the workspace reruns the setup script of each table with "Run setup automatically" on (ADR 0038).
3. Each member runs `junto update` on their laptop. It downloads the new helper from the room server, checks its
   checksum, and restarts the helper service.
   - The sidebar shows "The room server was updated…" to anyone whose helper binary differs from the server's.
     `junto doctor` reports the same.

**Gotchas:**
- **Renaming (`JUNTO_HOSTNAME`)**: edit the variable, then Pull and redeploy. Tailscale renames the machine; no new
  sign-in is needed. If the new name answers "no webserver configured", the serve rule is still stored under the old
  name. Fix it in a `junto-app` console with `tailscale --socket=/tmp/tailscaled.sock serve reset`, then restart
  `junto-app`.
- **Never remove the volumes.** `junto-data` holds the chat database, the encryption key, GitHub tokens and
  Tailscale state.
- **Server security.** Portainer usually runs rootful Docker, so an escape from the workspace is root on that server.
  Keep the server free of anything else you care about, and keep Portainer itself off the public internet.

## Running the room server by hand (without `junto up`)
```bash
JUNTO_HOSTNAME=junto-<you> JUNTO_HOST_LOGIN=<your tailnet login> docker compose -f docker/compose.yaml up --build
```
- `JUNTO_HOST_LOGIN` is required: the app refuses to start without it (ADR 0021).
- Optional: `JUNTO_WS_MEM` (default `6g`), `JUNTO_WS_CPUS` (default `3`; must not exceed your CPU count),
  `JUNTO_WATCH_POLL=1`, `JUNTO_GITHUB_CLIENT_ID`. The full list is `packages/shared/src/room-env.ts`.
- Watch the logs for two sign-in URLs (app first, then workspace). Open each and sign in as yourself.
- Admin console → Machines: `junto-<you>` with `tag:junto-app` and `junto-<you>-ws` with `tag:junto-ws`. If a name
  got a `-1` suffix, an old machine with that name exists: delete it and restart.
- `https://junto-<you>.<tailnet>.ts.net` → "Hello, <your name>".
- `ssh dev@junto-<you>-ws` → a shell; `sudo apt-get update && sudo apt-get install -y jq` works.
- `docker compose -f docker/compose.yaml down && … up -d` → no new sign-in (state is on the volumes).

## Linux host
**Rootless Docker is strongly recommended** (SPEC §9.2): container root then maps to your unprivileged user.
1. Install with Docker's guide (`dockerd-rootless-setuptool.sh install`), then
   `export DOCKER_HOST=unix://$XDG_RUNTIME_DIR/docker.sock` (add it to your shell profile).
2. ⛔ Resource limits (`mem_limit`, `cpus`, `pids_limit`) need cgroup v2 **delegation** for user services:
   ```bash
   sudo mkdir -p /etc/systemd/system/user@.service.d
   printf '[Service]\nDelegate=cpu cpuset io memory pids\n' | sudo tee /etc/systemd/system/user@.service.d/delegate.conf
   sudo systemctl daemon-reload
   ```
   Then log out and back in. Without it, Compose errors or silently ignores the limits.
3. Check: `docker info` lists `rootless` under Security Options, and
   `docker inspect junto-workspace --format '{{.HostConfig.Memory}}'` shows the limit.
4. Optional: `loginctl enable-linger $USER`, so the table keeps running after you log out.
5. Raise the inotify watch limit if you see `ENOSPC`: `echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/90-inotify.conf && sudo sysctl --system`.

## macOS host
- Docker Desktop → Settings → Resources: give the VM **at least 8 GB** of memory, or the 6 GB workspace limit means
  little, and at least 4 CPUs (or set `JUNTO_WS_CPUS` lower).
- Docker Desktop runs containers in a Linux VM, which is the extra host boundary (SPEC §9.2). Container root is root
  in that VM, so the escape test's uid-map check shows a WARN; that's expected.
- _(⚠ M1: record first-boot time, how `docker logs` looks, and whether file watching works, ADR 0003.)_

## Members
1. Install Tailscale and accept the host's tailnet invite.
2. Install Claude Code and run `claude` once to sign in.
3. Paste the command from the host's **Invite** message: `curl -fsSL https://<host>.<tailnet>.ts.net/install.sh | sh`

The installer downloads the `junto` binary from the room server (checksum-verified) and runs `junto join`, which
finds Claude Code through your shell (nvm/mise installs work), writes the SSH alias for the workspace, and installs
the helper as a background service: a systemd user unit on Linux (`~/.config/systemd/user/junto-helper.service`),
a LaunchAgent on macOS (`~/Library/LaunchAgents/dev.junto.helper.plist`). `junto helper start|stop|status` control it;
logs are in `~/.junto/logs/helper.log` (macOS) or `journalctl --user -u junto-helper` (Linux). The web UI's Setup
checklist turns green as each piece works.

## Troubleshooting
| Symptom | Likely cause | Fix |
|---|---|---|
| App logs `EROFS: read-only file system` | something writes outside `/data`, `/workspace`, `/tmp` | point it at `/tmp`; never relax `read_only` |
| `permission denied` on `/data` or `/workspace` | the volume was created before the image had the folder owned by 1000 | fix the image, then recreate the (test!) volume |
| `tailscale up` error about non-default flags | flags changed since the last start | use the same flags, or add `--reset` once |
| Machine name ends in `-1` | an old machine with that name exists | delete it in the admin console, restart |
| Member's browser or `junto join` can't reach the Room | not in `group:junto` | add their login to `group:junto` in the tailnet policy |
| 401 in the browser over the tailnet | the request came from a tagged device, or not through serve | open from a person's device; `docker exec junto-app tailscale --socket=/tmp/tailscaled.sock serve status` |
| App container restarting, logs say `missing JUNTO_HOST_LOGIN` | `~/.junto/.env` predates ADR 0021, or a hand-run compose | `junto up` → [u]pdate, or set it |
| `cpus: 3` error at startup | fewer than 3 CPUs | set `JUNTO_WS_CPUS` |
| Limits not applied (Linux rootless) | no cgroup delegation | see Linux host step 2 |
