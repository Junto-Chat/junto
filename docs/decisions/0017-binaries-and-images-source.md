# 0017 — Where `junto up` gets binaries and images

**Status:** Accepted (2026-11-21; PLAN G25 adopted under "go ahead", flagged to the founders)

## Context
In v1 the app serves the binaries, but the host has no server yet when running the GitHub one-liner. Images are
"built locally", but the host only has a binary, not a checkout. `raw.githubusercontent.com` only works for a public repo.

## Decision
- A release workflow publishes the four binaries and `checksums.txt` to GitHub Releases on each `v*` tag. The
  repo-root `install.sh` (host path) downloads from `…/releases/latest/download/`.
- Members install from the room server: the app image builds and carries the four binaries (`/app/downloads`) and
  serves `/install.sh` and `/download/*` (the only routes without identity headers), so CLI and server versions match.
- `junto up` builds `junto/app:<v>` and `junto/workspace:<v>` with Docker from the git tag matching its own version
  (Docker builds straight from a git URL), or from a local checkout with `--source <dir>`. Until the repo is public
  the founders use `--source`.

## Consequences
- A public repo + a tag is needed for the zero-checkout host path; private-repo founders need a checkout.
