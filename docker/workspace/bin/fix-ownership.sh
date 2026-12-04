#!/usr/bin/env bash
# Every ~10 s, give anything under /workspace not owned by dev (1000:1000) back to dev, so
# files created with sudo stay editable from the web editor (SPEC §3.1 A2).
# chown -h changes a symlink itself and never follows it. -xdev stays on the volume.
while true; do
  find /workspace -xdev \( ! -uid 1000 -o ! -gid 1000 \) -print0 2>/dev/null \
    | xargs -0 -r chown -h 1000:1000 2>/dev/null || true
  sleep 10
done
