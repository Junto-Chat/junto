# 0009 — Safe app-side git

**Status:** Accepted (2026-11-21; PLAN G14 proposal adopted under "go ahead", flagged to the founders)

## Context
The git panel runs git in `junto-app` (which holds the DB and tokens) against repos in `/workspace`, which the AIs
control, including `.git/`. SPEC §9.2 asked for hooks off and dangerous config overridden, but a block-list misses
things: repo config can run programs (`filter.*.clean/smudge/process`, `diff.*.textconv`, `diff.external`,
`gpg.program`, `core.fsmonitor`, `core.sshCommand`, `credential.helper`, …) or point git elsewhere
(`core.worktree=/data` would make "stage all" commit the secrets, `url.*.insteadOf` could send a push and the token to
another host, `include.path` pulls in more config, `http.proxy` + `http.sslVerify=false` exposes the token). `.git`
itself could be a symlink or a `gitdir:` file pointing into `/data`.

## Decision
`packages/server/src/git/safe-git.ts` is the only code that spawns git (ESLint enforces it). Three layers:
1. **Repo guard** before every room-repo command (clean result cached ~2 s): `.git` is a real directory; no symlink
   anywhere inside it (objects/ contents skipped); no `commondir`, `config.worktree`, `objects/info/alternates`;
   repo config read as data (`git config --file … --list --null`) and **every key must be on an allow-list**
   (core basics, remote/branch url/fetch/merge, user.*, pull/push/fetch basics, submodule url/active, advice/color/gc).
   Anything else refuses with the offending keys and `git config --unset <key>` instructions.
2. **Process:** argv only (no shell); a fixed minimal env (never `process.env`; `HOME` an empty dir, no system/global
   config, no prompts, `GIT_ALLOW_PROTOCOL=https`, `GIT_OPTIONAL_LOCKS=0`, `GIT_CEILING_DIRECTORIES`); `-c` overrides for
   every program-running key; explicit `--git-dir`/`--work-tree`; `--no-ext-diff --no-textconv` on diff/log/show;
   file contents via `cat-file`; timeouts; `index.lock` retried briefly, never deleted.
3. **Credentials:** network commands only, the clicking user's decrypted token in that child's env, handed to git by
   `GIT_ASKPASS=/app/git/askpass.sh`; the URL comes from `rooms.remote_url`, never `.git/config`. Every git stderr is
   scrubbed of token patterns before it's logged or returned.

## Consequences
- An AI that sets an unusual config key makes the panel refuse until it's unset; the message says how.
- Tested with real temp repos (planted hooks, fsmonitor, filters, textconv, worktree, insteadOf, include, symlinks,
  GIT_DIR in the server env) and by escape test 9 on the real stack.
