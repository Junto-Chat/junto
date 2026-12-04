# 0010 — "Connect GitHub" uses an OAuth App in v1; GitHub App in v2 or v3

**Status:** Accepted (2026-11-20)

## Context
"Connect GitHub" (SPEC F10.3) uses GitHub's device flow. It can be backed by an OAuth App or a GitHub App;
both use the same device-flow endpoints, so the code is nearly identical (SPEC §14.9, PLAN G15).

- **OAuth App:** users only approve the device code; tokens don't expire, so there's no refresh code. But the
  `repo` scope gives access to all of the user's repos, and orgs with third-party restrictions must approve it.
- **GitHub App:** access limited to the repos it's installed on, with narrow permissions. But users (or org admins)
  must also install it, and its user tokens expire after 8 hours by default. Refreshing them likely needs the
  client secret, which open-source code can't keep (to be checked against GitHub's docs when we switch).

## Decision
- v1 uses an **OAuth App**, registered by the founders, with scopes `repo read:user user:email` and device flow enabled.
- The client ID ships as a default and can be overridden with `JUNTO_GITHUB_CLIENT_ID`. No client secret anywhere.
- Switch to a **GitHub App in v2 or v3**, before the public release (SPEC §15).

## Consequences
- Fastest onboarding for v1: matches the "only approve the GitHub device flow" rule exactly.
- Junto's server holds tokens that can reach all of a user's repos. Acceptable for v1: tokens are encrypted in
  `junto-app` and used only when a person clicks in the git panel.
- v1 must not depend on all-repos access (no "list all my repos" feature), so the switch stays a small change.
- Switching later means every user reconnects GitHub once and installs the GitHub App on their repos.
