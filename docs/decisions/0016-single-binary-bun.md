# 0016 — The `junto` CLI is one bun-compiled binary per OS/arch; macOS signing

**Status:** Accepted (2026-11-21; PLAN G27 adopted). ⚠ macOS run test pending on Stef's Mac.

## Context
SPEC F10.0: laptops install with one `curl | sh` line and need no Node.js. The CLI + helper must be a single
self-contained executable for linux/darwin × x64/arm64.

## Decision
- `bun build --compile` (bun pinned as a dev dependency of `@junto/helper`, same version in CI and the app image),
  `--target=bun-<os>-<arch>`, version injected with `--define`. Node single-executable applications are the
  fallback if bun ever breaks something.
- Files the CLI needs at runtime (the compose file, the SPEC F1 tailnet policy) are embedded by
  `scripts/embed-assets.ts`, which writes `src/generated/assets.ts` as string constants (no bundler-specific
  imports; works the same under Node and bun). It runs before dev, test and build.
- `checksums.txt` in `sha256sum` format ("<hash>  <file>").
- macOS arm64 binaries must be code-signed (ad-hoc is enough) or macOS kills them (`Killed: 9`). The build ad-hoc signs
  darwin binaries when `rcodesign` (Linux) or `codesign` (macOS) is available, and says so when it isn't.

## Consequences
- Each binary carries the bun runtime (tens of MB). The app image carries all four (ADR 0017).
- The compiled binary is smoke-tested (version, hook, helper against a dev server) in CI, not just the Node build.
