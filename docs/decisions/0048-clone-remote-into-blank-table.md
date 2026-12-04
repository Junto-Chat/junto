# 0048 — Saving a remote on a blank table clones it

**Status:** Accepted (Sam)

A table created with an empty repo used to stay empty when someone later saved its GitHub remote:
only Fetch, Pull and Push used the URL. Now, when the remote is saved and the table's repo has no
commits, the app brings the remote in, as if the table had been created from it:

- It fetches with the saving user's GitHub token (none: public repos only), like the clone at
  table creation (PLAN step 4.7), into `refs/remotes/origin/*`, and checks out the remote's default
  branch (`ls-remote --symref HEAD`, else `main`, `master`, or the first branch). The table's default
  branch is set to it.
- Untracked files already in the folder stay. If one has the same path as a file in the remote,
  checkout refuses and the chat says why; nothing is overwritten.
- The file watcher pauses during the checkout. Afterwards the table goes through the same "ready"
  steps as a new cloned table: a silent baseline snapshot (no "500 files changed"), the Docker check
  and, if the table runs setup by itself, setup.
- A repo with commits is never touched; an empty remote gets a note to push to it.

Messages: "Cloning github.com/o/r…", then "Cloned github.com/o/r (main)." or "Clone failed: …".
