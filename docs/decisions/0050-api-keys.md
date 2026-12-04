# 0050 — Image generation, API keys and more AIs: in the helper now, held by the room later

**Status:** Part A and image generation accepted and built (Sam, 2026-11-27: "image gen first, then API
keys as planned; DeepSeek, OpenRouter with any model, Ollama and Hermes Agent as AI choices; phone use and
keys held by the room later"). Part B is proposed and deferred.

Sam rejected adding a `junto gen` command to the AIs' command guard. Nothing here changes
`packages/helper/src/claude/guard.ts`: the guard's checks are the same for every agent.

## Image generation on the GPT subscription (Codex)
- Codex 0.172 has a built-in image tool that uses the ChatGPT sign-in. The helper turns it on
  (`-c features.image_generation=true`) and Codex saves images in `$CODEX_HOME/generated_images`, i.e. the
  run's scratch `.codex-home`, which the agent itself can't reach.
- After each turn the helper uploads the new files (`Provider.madeFiles`, `RunManager.uploadMade`). The
  server attaches them to the AI's reply and copies them to `generated/` in the table's repo.
- The cost of not changing the guard: Claude, Gemini and the others can't make an image as one step of a
  bigger task. People tag Codex, Hermes or an OpenRouter generator AI for it.

## Part A — API keys and new AIs in the existing helper (built)

### Keys
- **Keys live on the laptop** in `~/.junto/keys.json` (mode 0600, like `config.json`; OS keychains are a
  later option). `junto key set|rm|list` with names `anthropic | openai | google | openrouter | deepseek`.
  `set` reads the key without echoing it, or from a pipe. The server never sees a key.
- **Sign-in per AI** (`agents.auth`, migration 025): `subscription`, `apiKey` or unset. Unset leaves the
  environment as it is (how AIs ran before). The helper builds each run's environment (`keys.ts`,
  `agentEnv`):
  - `subscription` removes every key variable the AI's CLI could read, so a key someone happens to have
    exported can't be billed instead of their plan;
  - `apiKey` sets the saved key in every variable the CLI reads, falling back to one already exported. A
    missing key fails the turn with "run `junto key set <name>`".

  | AI | Key | Variables |
  |---|---|---|
  | Claude Code | anthropic | `ANTHROPIC_API_KEY` |
  | Codex | openai | `CODEX_API_KEY`, `OPENAI_API_KEY` (and no `auth.json` link in the scratch `CODEX_HOME`) |
  | Gemini CLI | google | `GEMINI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY` |
  | opencode, Hermes Agent | all saved keys | each provider's variable; the model picks one |
  | DeepSeek | deepseek (always) | `DEEPSEEK_API_KEY` |
  | OpenRouter | openrouter (always) | `OPENROUTER_API_KEY` |
  | Ollama | none | — |

- The helper reports per AI whether its key is saved (`ProviderStatus.keySet`) and re-reports when
  `keys.json` changes, so Settings can say "run `junto key set …`".

### New AIs
`AgentProvider` gains `deepseek`, `openrouter`, `ollama` and `hermes` (all beta until confirmed on a laptop).
- **DeepSeek, OpenRouter and Ollama run through opencode** (`providers/via-opencode.ts`): the same config,
  permissions and guard plugin as the opencode AI, with the model under the provider's prefix
  (`deepseek/…`, `openrouter/…`, `ollama/…`). Ollama is declared as an OpenAI-compatible provider at
  `$OLLAMA_HOST` (default `127.0.0.1:11434`). Its model list comes from `ollama list` on the laptop
  (`ProviderStatus.models`).
- **OpenRouter: any model.** The model picker loads OpenRouter's four public lists through the app
  (`GET /api/models/openrouter`, cached for an hour, since the browser's CSP only allows our origin) and groups
  them: works in the workspace (tool-using text models), makes images, video or audio, chat only.
- **Generator AIs.** Image, video and audio models, and chat models without tools, can't work in the
  workspace. The helper runs itself as the turn (`junto gen openrouter`, hidden), calls OpenRouter with the
  laptop's key (`/images`, `/videos` with polling, `/audio/speech`, `/chat/completions`), saves the files
  in the scratch `generated/` and uploads them like Codex's images. The generator gets only the triggering
  message (mentions removed), not the whole §6.2 turn. A handoff gets a short note: generators keep no
  conversation. The AI runs no commands, so the guard is unchanged.
- **Hermes Agent** (`providers/hermes.ts`, v0.19+): `hermes chat -q <turn> -Q --resume <id>` with
  `-t terminal,image_gen,video_gen`. Its own home is in the scratch folder (`HERMES_HOME`), with links to the
  person's `.env` and `auth.json` and a copy of their `config.yaml` minus their hooks, plus our
  `pre_tool_call` shell hook (`junto hook pretooluse --format hermes`). The hook runs the same guard on
  its `terminal` tool, allows its `image_generate` / `video_generate` tools (they write into Hermes's own
  home, like Codex's image tool) and blocks everything else, including MCP tools. Images and videos in
  `$HERMES_HOME/cache/{images,videos}` are uploaded after the turn. Verified against the real 0.19 CLI:
  the config parses (`hermes hooks list`) and a disallowed terminal command gets Hermes's block decision.

### Security
Unchanged boundary: keys never leave the laptop, and every shell command still passes the same guard. New
egress: the app fetches OpenRouter's public model lists (no key, no user data).

### Not verified yet (needs a laptop with keys)
Real turns for each new AI, OpenRouter's video and speech responses end to end, and Codex's
`CODEX_API_KEY` taking precedence in `exec`.

## Part B — keys held by the room, runs without a laptop

### Shape
```
phone/browser ──▶ junto-app ──(run)──▶ room runner (in junto-workspace) ──▶ provider CLI
                    │  keys (encrypted)          │
                    └──── LLM key proxy ◀────────┘  (per-run token, never the real key)
```
1. **Keys stored by the app.** Users paste a key in Settings (which works on a phone). The app encrypts it
   with `secrets/crypto.ts`, as it does GitHub tokens, under `/data`. It's per user and never shown again.
2. **A room runner in `junto-workspace`.** It's the helper's run loop, started by the workspace's own
   supervisor, and it runs the same provider CLIs. The CLIs run inside the workspace, so they don't need
   the `ssh <alias>` guard: the workspace already is the sandbox. Every AI with "Run on: room" is sent here
   instead of to its owner's helper (`run-service.ts` dispatch, around :452). Offline handling is the
   same as for helpers (F4.3).
3. **An LLM key proxy in `junto-app`.** For each run the app issues a token tied to that run, its model,
   its owner and a spending cap, and valid only while the run lasts. The CLI calls the proxy through its
   base URL setting (`ANTHROPIC_BASE_URL`, Codex `model_providers.base_url`, OpenCode provider `baseURL`,
   Gemini ⚠ verify). The proxy swaps the token for the real key and forwards the request to the provider,
   counting exact tokens on the way through. It is an HTTP forwarder: it never executes anything from
   /workspace.

### What it costs us (open questions)
- **A new path between the containers.** Today they share only the volume. The proxy needs either a
  Unix socket on `/workspace` (served by the app, on the volume both already share) or a tailnet grant
  from `tag:junto-ws` to the app, which breaks a rule enforced by `tailnet-policy.test.ts`. The socket is
  the smaller change. Either way, §9 and the escape test need a new case: "the workspace can reach only
  the proxy, with only a live run token".
- **Every AI has sudo in the workspace**, so another AI could read a running agent's token from its
  environment. A short lifetime and the tie to one run and one model limit what it could spend, and the
  spending cap limits how much. This would be a new documented gap in §9.3, like LAN egress.
- **Transcripts would sit where every AI can read them.** Provider session files (whispers included)
  would live in the workspace. Options: (a) the runner keeps no session and the app replays the history
  each turn, which costs more tokens and loses CLI resume; (b) accept it and warn that whispers to room
  AIs are not private; (c) **our own agent loop inside `junto-app`**: it calls the APIs directly,
  keeps the transcript in the DB and sends only tool calls (bash, read, write) to a small executor in the
  workspace. (c) is the cleanest for privacy and keys, but we would maintain an agent ourselves instead
  of reusing Claude Code and Codex. Decide before building B.
- **Spending controls.** Per-user monthly cap and per-run cap, enforced by the proxy. The owner sees
  their spending in Table Settings.
- **The app container's rules.** The proxy makes outbound HTTPS calls to the providers, which
  `junto-app` already does for GitHub. Nothing new is executed there.

### Phone use
With B, someone on a phone can tag their own AI and get a reply with no laptop running. Chat and the
Git panel already work on phones. Paste a key once, then tag your AI.

### Rough size
Bigger than A: the runner and its supervision in the workspace, the proxy with tokens and caps,
encrypted key storage and its settings UI, dispatch to helper or room, spec changes (§6, §9, F4, F10),
and a new round of the escape test. Option (c) adds the agent loop on top.

## Order
1. ~~Build A~~ (done), and image generation (done).
2. Decide the transcript question for B ((a), (b) or (c)), and the socket vs tailnet path.
3. Spike the proxy with Claude Code through `ANTHROPIC_BASE_URL` from the workspace, then write B into SPEC.
