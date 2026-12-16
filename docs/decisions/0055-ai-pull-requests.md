# 0055: AIs can open pull requests

Date: 2026-12-16. Status: accepted, requested by Sam. Extends ADR 0028.

AIs could push branches, but a human had to open the pull request on GitHub.

- The AI runs `junto git pr <branch> '<title>' ['<body>']` on its owner's laptop, through the same broker as `junto git push`: identity from tailscale serve, table from the running turn, GitHub call from the app with the owner's token.
- The pull request goes from an already pushed branch into the table's default branch, in the table's own repo. The command does not push.
- No approval card: nothing lands until a human merges, and pushing the branch already needs none. The prompt tells AIs to open one only when asked. The table gets a system message with the link.
- *(2026-12-16, from Sam)* `junto git pr-edit <number> ['<title>' ['<body>']]` edits any pull request in the table's repo, also without a card. A title alone keeps the description. The number alone shows the current text, so the AI can revise it instead of overwriting it blind. Edits are posted to the table.
- No merge, close or comment commands.
- The guard accepts the title and body only as single-quoted text, as it does for ssh commands, so the laptop's shell expands nothing.
- The OAuth App's `repo` scope already covers this. The planned GitHub App will need *Pull requests: read & write*.
