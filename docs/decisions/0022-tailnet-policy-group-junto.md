# 0022 — Tailnet policy: `group:junto` and merge-friendly blocks

**Status:** Accepted (2026-11-23). Changes SPEC F1, F10.1, F10.2, F10.5.

## Context
The first real deployment went onto a tailnet that already had its own rules (a team group, tagged servers, a
non-default SSH section). Two problems with the v1 policy showed up:
- It was written as a whole file to paste over the default ("it REPLACES the allow-all rule, merge it if you have
  custom rules"), with no help merging. Mis-merging is a security problem: keeping the default `"src": ["*"]` rule
  lets the workspace container (AIs with sudo) reach every laptop.
- Room access was `autogroup:member`: everyone on the tailnet could open the room, read the chat and SSH into the
  workspace as `dev`. Junto has no other access control (tailnet identity is the identity, SPEC §3.2), so on a shared
  tailnet that is everyone.

## Decision
- Room access is **`group:junto`**, for both the grant to `tag:junto-app`/`tag:junto-ws` and the workspace SSH rule.
  `junto up` fills in the host's login (from `tailscale status --json`, the same as `JUNTO_HOST_LOGIN`).
- Adding a member is one admin step per person: add their tailnet login to `group:junto`. The Invite dialog reminds
  the host, and `junto join`'s "can't reach the room server" message tells the member to ask for it. The app still
  doesn't edit the policy (that would need a Tailscale API key, SPEC §13).
- `docker/tailnet-policy.hujson` is written as labelled blocks ("add to the end of `groups`", `tagOwners`, `grants`,
  `ssh`). On a fresh tailnet the whole file replaces the default; otherwise the blocks are merged and the ones marked
  *fresh tailnet only* (member-to-member grant, the default `check` SSH rule) are skipped. Delete the allow-all
  either way.
- `docker/test/tailnet-policy.test.ts` checks the properties, not the wording: valid HuJSON, both tags owned by
  admins, nothing from `tag:junto-ws` or `*`, only `group:junto` reaches the room's tags, workspace SSH is `accept`
  as `dev` only, and the host login can't break out of its JSON string.

## Consequences
- Onboarding gains one manual step per member (CLAUDE.md's onboarding bar updated). It's the price of a room that
  stays private on a shared tailnet.
- A member who isn't in the group can't reach the app at all, so the hint lives in `junto join` and docs, not the UI.
- Hosts who applied the old policy keep working; switching means replacing `autogroup:member` with `group:junto` in
  the two Junto rules.
