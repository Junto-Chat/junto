#!/bin/sh
# Fails if the dev fake identity leaked into the build output (ADR 0006). Not shipped in the image.
set -eu
dir="${1:-dist}"
if grep -rq 'JUNTO_DEV_FAKE''_IDENTITY' "$dir"; then
  echo "dev fake identity found in $dir" >&2
  exit 1
fi
