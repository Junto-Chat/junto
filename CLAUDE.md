# CLAUDE.md

Junto is a bring-your-own-AI group chat. Each table has one shared workspace. The room uses separate app and workspace containers.

Read docs/SPEC.md first. It is authoritative. Work on the current v1 milestone only. Follow docs/history/PLAN.md in order, raise its spec gaps before building the affected milestone, and record milestone verification in docs/history/progress.md. Agree on spec changes with the owner, then update the spec and add an ADR. See docs/development.md for commands and engineering rules.

Use pnpm 10 and Node 22. The monorepo uses strict TypeScript, Fastify, SQLite, React and Vite. Define REST and WebSocket payloads in packages/shared with Zod and validate both ends. Use design tokens in web code and check layout changes below 768px. Run pnpm test, pnpm lint, pnpm typecheck and pnpm format:check. Keep Linux and macOS onboarding working.

Keep the app and workspace isolated. Secrets, GitHub tokens and the chat DB live in the app's /data. Treat /workspace as untrusted. The app never executes workspace code. App-side Git disables hooks and dangerous config. File APIs guard traversal and symlinks. No Docker socket, extra privileges or shared app network in the workspace.

AIs run on the owner's laptop and work via SSH to the one shared workspace. Follow the helper's tool guard. Keep the workspace image lean and put project installs in .junto/setup.sh. Use the Git broker for network operations. Keep onboarding to one install command plus sign-ins and approvals described in the spec.

Deliberate prompt changes belong in packages/helper/src/prompts/system.ts and docs/SPEC.md. Cover protocol schemas, path guards, prompt building, snapshots and stream parsing with tests where relevant.
