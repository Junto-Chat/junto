# Contributing to Junto

Thanks for helping. Junto is built *with* Junto: most changes are made by people and their AIs working
together at a table, so the repo is set up to be easy for both.

## Getting started

```bash
pnpm i          # Node 22.12+ and pnpm 10 (corepack enable, or npm i -g pnpm@10)
pnpm dev        # server on 127.0.0.1:3000 + the web UI on Vite, with a fake dev identity
pnpm test       # Vitest; pnpm e2e for the Playwright smoke tests
pnpm lint && pnpm typecheck && pnpm format:check
```

- [`docs/SPEC.md`](../docs/SPEC.md) is the source of truth for behaviour. If a change alters behaviour, update it
  and add a short decision note in [`docs/decisions/`](../docs/decisions/).
- [`CLAUDE.md`](../CLAUDE.md) holds the rules and commands. Point your AI at it; humans will find it useful too.
- [`docs/setup.md`](../docs/setup.md) covers running the real two-container room server.

## Pull requests

1. Keep each PR focused: one feature or fix, with tests for protocol schemas, path handling, the context builder
   and anything security-related.
2. Check light and dark themes and phone width (< 768 px) for any UI change.
3. CI runs lint, typecheck, format, unit tests, the Playwright smoke tests and both image builds.

## Security rules that never bend

The split between the locked-down app container and the AIs' workspace container is the main defence. Read
`docs/SPEC.md` §9 before touching anything in `docker/`, the file APIs, git handling or secrets. Never report a
vulnerability in a public issue: see [SECURITY.md](SECURITY.md).

## License of contributions

Junto is licensed under the [Apache License 2.0](../LICENSE). By submitting a contribution you
agree that it is licensed under the same terms, and that the project's maintainers may also license it under
other terms, including commercial ones.
