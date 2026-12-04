#!/usr/bin/env bash
# junto-workspace entrypoint. Runs as root; AIs log in as dev over Tailscale SSH.
set -euo pipefail

: "${TS_HOSTNAME:?TS_HOSTNAME must be set}"
L=/usr/local/lib/junto
STATE=/home/dev/.junto-tailscale # on the devhome volume: identity survives image updates
mkdir -p "$STATE" && chmod 700 "$STATE"

echo "junto-workspace: starting tailscaled (userspace networking)"
tailscaled --tun=userspace-networking --statedir="$STATE" &
TSD_PID=$!
for _ in $(seq 100); do [ -S /var/run/tailscale/tailscaled.sock ] && break; sleep 0.1; done

# Keep these flags identical on every start: `tailscale up` refuses changed flags without --reset.
echo "junto-workspace: tailscale up as $TS_HOSTNAME with Tailscale SSH (first run prints a sign-in URL)"
tailscale up --hostname="$TS_HOSTNAME" --ssh --advertise-tags=tag:junto-ws

install -d -o 1000 -g 1000 /workspace/.junto-runtime \
  /workspace/.junto-runtime/setup /workspace/.junto-runtime/setup/requests /workspace/.junto-runtime/setup/runs

# Restart a background helper if it crashes.
keep_running() { while true; do "$@" || true; sleep 2; done; }
keep_running "$L/fix-ownership.sh" &
keep_running /usr/local/bin/node "$L/runtime-reporter.mjs" & # ports.json now, heartbeat in M7
keep_running /usr/local/bin/node "$L/setup-runner.mjs" &      # ADR 0008: runs .junto/setup.sh

echo "junto-workspace: ready"
wait "$TSD_PID" # the container lives as long as tailscaled
