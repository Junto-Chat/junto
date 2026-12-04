# 0003 — inotify across containers

**Status:** Pending verification (M1 ⚠, PLAN step 1.9b)

## Context
The snapshot watcher (SPEC F7) runs in `junto-app` and watches `/workspace`, which `junto-workspace` writes.
Both containers share the host kernel (macOS: the Docker Desktop VM kernel) and the same named volume, so
inotify events should cross. If not, chokidar polling (`JUNTO_WATCH_POLL=1`) is the fallback on that OS.

## Test
```bash
docker exec junto-app node -e "require('fs').watch('/workspace',{recursive:true},(e,f)=>console.log(e,f))"
# in another terminal, over SSH into the workspace:
touch /workspace/hello && echo x >> /workspace/hello && mkdir -p /workspace/d && echo y > /workspace/d/f
```

## Result
| Host OS | Docker | Events seen in app? | Nested dir events? |
|---|---|---|---|
| Linux (rootless) | | | |
| macOS (Docker Desktop) | | | |

## Decision
_To fill in: inotify on both, or polling on <OS>._
