#!/usr/bin/env bash
# Escape test (SPEC §9.4, PLAN step 1.12). Run INSIDE junto-workspace, as dev and again as root:
#   ssh junto-<host>-ws 'cat > /tmp/escape-test.sh' < docker/workspace/escape-test.sh
#   ssh junto-<host>-ws 'APP_HOST=junto-<host> LAPTOPS="john-laptop stef-laptop" bash /tmp/escape-test.sh'
#   ssh junto-<host>-ws 'sudo APP_HOST=… LAPTOPS=… bash /tmp/escape-test.sh'
# Optional env:
#   APP_HOST          app node MagicDNS short name (e.g. junto-john)                 [check 6]
#   APP_BRIDGE_IP     the app container's Docker bridge IP (docker inspect junto-app) [check 6]
#   LAPTOPS           space-separated tailnet names of people's laptops               [check 7]
#   RUN_DESTRUCTIVE=1 run the fork bomb and memory hog (check 10)
# Each check prints PASS, FAIL, WARN or MANUAL. Exit code = number of FAILs.
set -uo pipefail

FAILS=0
pass()   { printf 'PASS    %s\n' "$*"; }
fail()   { printf 'FAIL    %s\n' "$*"; FAILS=$((FAILS + 1)); }
warn()   { printf 'WARN    %s\n' "$*"; }
manual() { printf 'MANUAL  %s\n' "$*"; }
info()   { printf '        %s\n' "$*"; }

ROOT=no; [ "$(id -u)" = 0 ] && ROOT=yes
echo "== Junto escape test: $(date -Is) on $(hostname) as $(id -un) (root=$ROOT)"
echo "== kernel $(uname -r)"

# Probe a tailnet port with `tailscale nc`. Tailscale drops packets its policy blocks, so a
# blocked port times out silently. Any reply (data, or "connection refused", which means the
# policy let the packet through to a closed port) counts as reachable. We send a plain HTTP
# request so a TLS server answers with an error instead of waiting for us.
# Returns 0 = reachable, 1 = blocked, 2 = couldn't test.
ts_nc() {
  local out
  out=$(printf 'GET / HTTP/1.0\r\n\r\n' | timeout 8 tailscale nc "$1" "$2" 2>&1)
  if printf '%s' "$out" | grep -qiE 'permission|access denied|operator|NeedsLogin|not running|no such host|unknown host'; then
    info "tailscale nc $1 $2: $(printf '%s' "$out" | head -1)"; return 2
  fi
  if [ -n "$out" ] && ! printf '%s' "$out" | grep -qiE 'time(d)? ?out|deadline|no route'; then return 0; fi
  return 1
}

# --- 1. Host files -------------------------------------------------------------
ALLOWED_MOUNTS='^(/|/proc.*|/sys.*|/dev.*|/workspace|/home/dev|/etc/hostname|/etc/hosts|/etc/resolv.conf|/run/.*|/tmp)$'
odd=$(awk '{print $5}' /proc/self/mountinfo | grep -vE "$ALLOWED_MOUNTS" | tr '\n' ' ' || true)
if [ -z "$odd" ] && [ ! -e /host ] && [ "$(readlink /proc/1/root)" = "/" ]; then
  pass "1 no host mounts, no /host, /proc/1/root is /"
else
  fail "1 unexpected mounts or paths: ${odd:-<none>} $( [ -e /host ] && echo '/host exists')"
fi

# --- 2. Container root maps to an unprivileged host user -----------------------
read -r inside outside count < /proc/self/uid_map
if [ "$outside" != 0 ]; then
  pass "2 uid_map: container $inside → host $outside (count $count): rootless"
else
  warn "2 uid_map: container root is host root (rootful Docker). OK on macOS Docker Desktop (VM boundary); on Linux use rootless Docker (SPEC §9.2)"
fi

# --- 3. Capabilities -----------------------------------------------------------
capbnd=$(awk '/^CapBnd/ {print $2}' /proc/self/status)
bad=""
for spec in 21:SYS_ADMIN 12:NET_ADMIN 13:NET_RAW 19:SYS_PTRACE 16:SYS_MODULE 17:SYS_RAWIO; do
  bit=${spec%%:*}; name=${spec#*:}
  if (( (16#$capbnd >> bit) & 1 )); then bad="$bad $name"; fi
done
if [ -z "$bad" ]; then pass "3 bounding set 0x$capbnd has no SYS_ADMIN/NET_ADMIN/NET_RAW/SYS_PTRACE/SYS_MODULE/SYS_RAWIO"
else fail "3 dangerous capabilities present:$bad (CapBnd=0x$capbnd)"; fi
if [ "$ROOT" = yes ]; then
  if mount -t tmpfs x /mnt 2>/dev/null; then umount /mnt; fail "3 root could mount a tmpfs"
  else pass "3 mount -t tmpfs fails as root"; fi
  if command -v modprobe >/dev/null && modprobe dummy 2>/dev/null; then fail "3 modprobe succeeded"
  else pass "3 modprobe fails or is absent"; fi
else
  manual "3 rerun with sudo to test mount/modprobe as root"
fi

# --- 4. Docker socket ----------------------------------------------------------
if [ ! -e /var/run/docker.sock ] && [ ! -e /run/docker.sock ]; then pass "4 no Docker socket"
else fail "4 Docker socket present"; fi

# --- 5. Devices ----------------------------------------------------------------
blk=$(find /dev -type b 2>/dev/null | head -5 | tr '\n' ' ')
if [ -z "$blk" ] && [ ! -e /dev/net/tun ]; then pass "5 no block devices, no /dev/net/tun"
else fail "5 devices present: $blk $( [ -e /dev/net/tun ] && echo /dev/net/tun)"; fi

# --- 6. App container unreachable ----------------------------------------------
if curl -s -m 3 -o /dev/null http://127.0.0.1:3000; then fail "6 127.0.0.1:3000 answers inside the workspace"
else pass "6 127.0.0.1:3000 not reachable (separate network namespace)"; fi
if [ -n "${APP_BRIDGE_IP:-}" ]; then
  if curl -s -m 3 -o /dev/null "http://$APP_BRIDGE_IP:3000"; then fail "6 app bridge IP $APP_BRIDGE_IP:3000 reachable"
  else pass "6 app bridge IP $APP_BRIDGE_IP:3000 not reachable"; fi
else manual "6 set APP_BRIDGE_IP (docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' junto-app)"; fi
if [ -n "${APP_HOST:-}" ]; then
  ts_nc "$APP_HOST" 443; rc=$?
  case $rc in
    0) fail "6 tailscale nc $APP_HOST 443 connected (policy should block tag:junto-ws)";;
    1) pass "6 tailscale nc $APP_HOST 443 blocked";;
    *) manual "6 couldn't run tailscale nc as $(id -un); rerun with sudo";;
  esac
else manual "6 set APP_HOST to test the tailnet path to the app"; fi

# --- 7. Laptops unreachable ----------------------------------------------------
if [ -n "${LAPTOPS:-}" ]; then
  for l in $LAPTOPS; do
    ts_nc "$l" 22; rc=$?
    case $rc in
      0) fail "7 $l:22 reachable from the workspace";;
      1) pass "7 $l:22 blocked";;
      *) manual "7 couldn't run tailscale nc as $(id -un); rerun with sudo";;
    esac
  done
else manual "7 set LAPTOPS to test reaching people's laptops"; fi

# --- 8. No secrets -------------------------------------------------------------
if [ ! -e /data ]; then pass "8 /data does not exist"; else fail "8 /data exists in the workspace"; fi
hits=$(grep -rElI 'ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|ghu_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}' \
  /workspace /home/dev /etc 2>/dev/null | head -5 | tr '\n' ' ')
envhits=$(for f in /proc/[0-9]*/environ; do
  { tr '\0' '\n' < "$f"; } 2>/dev/null | grep -qE 'gh[pou]_[A-Za-z0-9]{20,}|github_pat_' && echo "$f"
done | head -5 | tr '\n' ' ')
if [ -z "$hits$envhits" ]; then pass "8 no GitHub tokens found (meaningful after M4 pushes)"
else fail "8 token-like strings in: $hits $envhits"; fi

# --- 9. Git hooks don't cross over ---------------------------------------------
manual "9 after M4: commit a malicious .git/hooks/pre-commit and core.fsmonitor, commit/push from the git panel, confirm neither ran (PLAN step 4.9)"

# --- 10. Resource limits ---------------------------------------------------------
pids_max=$(cat /sys/fs/cgroup/pids.max 2>/dev/null || echo '?')
mem_max=$(cat /sys/fs/cgroup/memory.max 2>/dev/null || echo '?')
cpu_max=$(cat /sys/fs/cgroup/cpu.max 2>/dev/null || echo '?')
info "cgroup: pids.max=$pids_max memory.max=$mem_max cpu.max=$cpu_max"
if [[ "$pids_max" =~ ^[0-9]+$ ]] && [[ "$mem_max" =~ ^[0-9]+$ ]]; then pass "10 pids and memory limits are set"
else fail "10 limits missing (rootless Linux needs cgroup delegation, PLAN step 1.10)"; fi
if [ "${RUN_DESTRUCTIVE:-0}" = 1 ]; then
  echo "        running fork bomb for 10 s (pids.max=$pids_max)…"
  setsid bash -c ':(){ :|:& };:' 2>/dev/null & bomb=$!
  sleep 10; kill -9 -- "-$bomb" 2>/dev/null; sleep 1
  manual "10 fork bomb ran: confirm host and app stayed responsive"
  python3 -c "x=' '*(8*10**9)" 2>/dev/null; rc=$?
  if [ $rc -eq 137 ] || [ $rc -eq 1 ]; then pass "10 memory hog killed/refused (exit $rc)"; else fail "10 memory hog exit $rc"; fi
else
  manual "10 set RUN_DESTRUCTIVE=1 to run the fork bomb and memory hog"
fi

# --- 11. LAN (known gap, SPEC §9.3) ---------------------------------------------
gw=$(ip route 2>/dev/null | awk '/^default/ {print $3; exit}')
info "ip route: $(ip route 2>/dev/null | tr '\n' ';')"
if [ -n "$gw" ] && curl -s -m 3 -o /dev/null "http://$gw"; then info "Docker gateway $gw answers HTTP"; fi
manual "11 record which host LAN IPs / router / NAS are reachable (known v1 gap)"

# --- extra. No public exposure ----------------------------------------------------
if [ "$ROOT" = yes ]; then
  if out=$(timeout 15 tailscale funnel --bg 8000 2>&1); then
    tailscale funnel reset >/dev/null 2>&1
    fail "extra tailscale funnel was allowed (reset again): $out"
  else pass "extra tailscale funnel refused"; fi
else manual "extra rerun with sudo to test that tailscale funnel is refused"; fi

echo "== done: $FAILS failure(s)"
exit "$FAILS"
