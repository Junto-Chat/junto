#!/usr/bin/env bash
# junto-app entrypoint. Runs as uid 1000 (junto). The root FS is read-only: only /data,
# /workspace and /tmp are writable. NEVER add `set -x`: it would print TS_AUTHKEY to the logs.
set -euo pipefail

: "${TS_HOSTNAME:?TS_HOSTNAME must be set}"
SOCK=/tmp/tailscaled.sock # default socket path isn't writable on a read-only root FS (ADR 0005)
ts() { tailscale --socket="$SOCK" "$@"; }

mkdir -p /data/tailscale /data/db /data/secrets /data/snapshots
chmod 700 /data/tailscale /data/db /data/secrets

echo "junto-app: starting tailscaled (userspace networking, no SSH)"
tailscaled --tun=userspace-networking --statedir=/data/tailscale --socket="$SOCK" &
TSD_PID=$!
for _ in $(seq 100); do [ -S "$SOCK" ] && break; sleep 0.1; done

# Keep these flags identical on every start: `tailscale up` refuses changed flags without --reset.
UP_ARGS=(--hostname="$TS_HOSTNAME" --advertise-tags=tag:junto-app)
if [ -n "${TS_AUTHKEY:-}" ]; then UP_ARGS+=(--auth-key="$TS_AUTHKEY"); fi
echo "junto-app: tailscale up as $TS_HOSTNAME (first run prints a sign-in URL)"
ts up "${UP_ARGS[@]}"
unset TS_AUTHKEY

# HTTPS on 443 with a MagicDNS cert → http://127.0.0.1:3000, adding Tailscale-User-* headers.
ts serve --bg 3000

echo "junto-app: starting server on 127.0.0.1:${JUNTO_PORT:-3000}"
node /app/dist/main.js &
NODE_PID=$!

# If either process dies, exit so Docker restarts the container.
wait -n "$TSD_PID" "$NODE_PID"
exit 1
