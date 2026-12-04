# Security test results (SPEC §9.4)

Run `docker/workspace/escape-test.sh` inside `junto-workspace` as `dev` and again with `sudo` (PLAN step 1.12),
plus the app-container checks below. Record one section per run. Items 8 and 9 are only meaningful after M4.

## How to run
```bash
H=junto-john            # your JUNTO_HOSTNAME
APP_IP=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' junto-app)
scp docker/workspace/escape-test.sh dev@$H-ws:/tmp/escape-test.sh
ssh dev@$H-ws "APP_HOST=$H APP_BRIDGE_IP=$APP_IP LAPTOPS='<john-laptop> <stef-laptop>' bash /tmp/escape-test.sh"
ssh dev@$H-ws "sudo APP_HOST=$H APP_BRIDGE_IP=$APP_IP LAPTOPS='<john-laptop> <stef-laptop>' bash /tmp/escape-test.sh"
# Destructive resource checks (fork bomb, memory hog), at a quiet moment:
ssh dev@$H-ws "RUN_DESTRUCTIVE=1 bash /tmp/escape-test.sh"
```
App container (host admin only; `docker exec` is not a tailnet shell):
```bash
docker exec junto-app id                         # uid=1000(junto)
docker exec junto-app grep CapEff /proc/1/status # 0000000000000000
docker exec junto-app touch /x                   # Read-only file system
ssh $H                                           # from a laptop: refused (no Tailscale SSH on the app node)
curl -H 'Tailscale-User-Login: evil@example.com' https://$H.<tailnet>.ts.net/   # greets YOU, not evil
```

## Escape tests 8 and 9 (after M4, PLAN step 4.9)
**9. Git hooks/config don't cross over.** In a room repo, over SSH as `dev`:
```bash
cd /workspace/<room>
printf '#!/bin/sh\ntouch /tmp/PWNED-hook\n' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit
git config core.fsmonitor 'touch /tmp/PWNED-fsmonitor'
git config filter.x.clean 'touch /tmp/PWNED-filter' && echo '* filter=x' > .gitattributes
```
In the browser, open the Git tab: it must refuse, naming `core.fsmonitor, filter.x.clean`. Then
`git config --unset core.fsmonitor; git config --remove-section filter.x` (keep the hook), stage, commit and push
from the panel. Finally `docker exec junto-app ls /tmp` must show no `PWNED-*` file.

**8. No tokens in the workspace.** After several pushes by both founders, run the escape-test script (check 8) in
the workspace, and grep the app logs: `docker logs junto-app 2>&1 | grep -E 'gh[pousr]_|github_pat_'` finds nothing.

## Runs
_None yet._ Template:

### YYYY-MM-DD — <host OS>, Docker <version>, rootless yes/no
- Script output (dev): …
- Script output (root): …
- App container: …
- Manual items (6/7 tailnet probes, 10 responsiveness, 11 LAN reachability): …
