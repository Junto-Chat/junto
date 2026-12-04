# 0002 — Inbound tailnet ports with tailscaled in userspace mode

**Status:** Pending verification (M1 ⚠, PLAN step 1.9a)

## Context
Dev servers run in `junto-workspace`, whose `tailscaled` uses `--tun=userspace-networking` (no `NET_ADMIN`).
SPEC F8 links ports as `http://<host>-ws.<tailnet>.ts.net:<port>`. We must know whether inbound tailnet
connections reach arbitrary local ports in userspace mode, and whether loopback-only servers are reachable.

## Test
In the workspace (over SSH):
```bash
tmux new -d -s t0 'python3 -m http.server 8000 --bind 0.0.0.0'
tmux new -d -s t1 'python3 -m http.server 8001 --bind 127.0.0.1'
```
From a laptop: `curl -m 5 http://<host>-ws.<tailnet>.ts.net:8000` and `…:8001`.
If 8000 fails: in the workspace, `sudo tailscale serve --bg --http=8000 http://127.0.0.1:8000` and retry.

## Result
| Host OS | Docker | 0.0.0.0:8000 | 127.0.0.1:8001 | Fallback needed? |
|---|---|---|---|---|
| Linux (rootless) | | | | |
| macOS (Docker Desktop) | | | | |

## Decision
_To fill in from the result, including what the §6.1 "bind to 0.0.0.0 or localhost" guidance should say._
