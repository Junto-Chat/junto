# 0025 — Tell members to update their helper by comparing binaries, not versions

**Status:** Accepted (2026-11-23). Changes SPEC F10.4.

## Context
The helper (prompts, guard, turn builder) and the room server ship together: the app image builds the `junto`
binaries and serves them with `checksums.txt` (ADR 0017). After a server update, members must run `junto update`, or
their AI keeps old behaviour. The only reminder compared `package.json` versions. That only changes on a release, so
an always-on server redeployed from `main` (Portainer) never prompted anyone. The checklist also hides once green.

## Decision
- The helper hashes its own executable once at startup (`os/self-build.ts`; null when run from source) and sends
  `build: {target, sha256}` in `helper.hello` (optional, so older helpers still connect).
- The server compares it with its own `checksums.txt` for that target (`helperUpdateAvailable` in
  `packages/shared/src/helper-build.ts`). It falls back to comparing versions when either side is unknown.
- The checklist exposes `helper.updateAvailable`. The sidebar shows a "run `junto update`" banner whenever it's true,
  independent of setup being done. `junto doctor` uses the same rule, and `junto update` says "already up to date"
  when the hashes match.

## Consequences
- Any rebuild that changes the binary prompts an update, even a no-op rebuild if the build isn't reproducible. A
  needless `junto update` is harmless (it verifies and swaps the binary, then restarts the helper).
- No auto-update: members still run one command, which keeps them in control of the binary their AI runs under.
