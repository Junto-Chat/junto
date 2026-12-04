# 0011 — Pull = fetch + fast-forward only

**Status:** Accepted (2026-11-21; PLAN G16 proposal adopted under "go ahead", flagged to the founders)

## Context
SPEC F6 has a Pull button but didn't define it, and v1 has no merge-conflict UI (PLAN G16).

## Decision
- Pull = `fetch` (with the clicking user's token, URL from the DB) then `git merge --ff-only refs/remotes/origin/<branch>`.
- If the branches have diverged, the panel says: "Your branch and origin/<branch> have both changed. Ask your AI to
  merge origin/<branch> (already fetched), then Push." The AI can merge locally because Pull's fetch updated the
  remote-tracking refs. (Reworded 2026-11-23: the old "Press Fetch, then…" read like a loop, since Pull already fetches.)
- Push is `git push --porcelain <db-url> HEAD:refs/heads/<branch>`; a rejection says "Remote has new commits: Pull first."

## Consequences
- The app never creates merge commits or conflict markers itself; merging is the AI's (or a human's over SSH) job.
