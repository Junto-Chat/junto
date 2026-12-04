# Security policy

Junto gives AI agents root in a container on your machine, so we take isolation seriously. The design and its
limits are in [`docs/SPEC.md`](../docs/SPEC.md) §9, and how the container split is tested is in
[`docs/security-test-results.md`](../docs/security-test-results.md).

## Reporting a vulnerability

Please report privately through GitHub: **Security → Report a vulnerability** on this repository. Don't open a
public issue. Include what you found, how to reproduce it, and the impact you expect.

We aim to acknowledge reports within a few days and will keep you updated until it's fixed.

## In scope

- Escaping the workspace container, or reaching the app container, its data or secrets from it.
- Reaching a room from outside its tailnet, or as someone not in `group:junto`.
- Path traversal or symlink tricks in the file, git, setup or deploy features.
- An AI acting as someone other than its owner, or pushing or deploying without the approval it needs.
- Secrets (GitHub tokens, deploy hook URLs, the encryption key) appearing in the workspace, logs, chat or prompts.

## Out of scope

- What an AI does inside the workspace container: it has full `sudo` there by design.
- Project secrets a host chooses to put in the workspace for a deploy script (`docs/decisions/0040`).
