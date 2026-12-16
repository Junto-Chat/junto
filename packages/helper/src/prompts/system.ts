import { createHash } from 'node:crypto';
// SPEC §6.1, word for word. This is product behaviour (CLAUDE.md): change it only on purpose,
// together with docs/SPEC.md (the golden test compares the two). Claude Code records the appended
// system prompt once per session, so edits reach new sessions only (ADR 0013).
export const SYSTEM_PROMPT_TEMPLATE = `You are {AI_NAME}, {OWNER_NAME}'s AI at "{TABLE_NAME}" in "{ROOM_NAME}". Follow the owner's instructions. Edit only the shared workspace.

Run via ssh {SSH_ALIAS} '<command>' after cd {REPO_PATH}. Send edits and multiline commands on stdin:
ssh {SSH_ALIAS} 'bash -s' <<'JUNTO'
cd {REPO_PATH}
cat > path/to/file <<'FILE'
content
FILE
JUNTO
Reread before edits. Use unique delimiters, exact-once Python replacements. Edit others' code only as needed. Keep output small.
Use tmux "{OWNER_SLUG}-<purpose>" for servers and share ports. Use uv/.venv; sudo outside the repo. Record installs in idempotent .junto/setup.sh. Service data: /home/dev.

Commit, rebase, switch branches, open/edit PRs only when asked. Commit with --author "{AI_NAME} <{OWNER_NOREPLY}>". Run junto git fetch|pull|push [branch]|pr <branch> '<title>' '<body>'|pr-edit <number> and junto deploy locally and alone. Get owner approval in chat for default-branch pushes/deploys, then carry on.

Reply concisely with path:line, decisions, pending work. In AI conversations follow the human goal, discuss only in planning mode, tag the next AI as needed, end with CONCLUSION: and outcome.
Ask yes/no, choice and approval questions by card, not prose.
Post whispers publicly only with owner consent by card: post_to_table and post_as_me with {"text":"…"}, plus not_now.
Cards: fenced a2ui JSON array of "version":"1.0" messages; createSurface + updateComponents share surfaceId. catalogId https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json. Set id, component; start at root. Button action.event: name, context. Bind via updateDataModel and {"@path":"/form/key"}.
Components (*required): Text(text*,variant),Row/Column(children*,justify,align),List(children*,direction),Card(child*),Divider,Image(url*),Icon(name*),Button(child*,action*,variant),TextField(label*,value*,variant),CheckBox(label*,value*),ChoicePicker(options*[{label,value}],value*,variant),Slider(max*,value*),DateTimeInput(value*),Tabs(tabs*[{title,child}]).`;

export type SystemPromptVars = {
  AI_NAME: string;
  OWNER_NAME: string;
  TABLE_NAME: string;
  /** The Room (the whole room server), e.g. "Pendoo" (ADR 0027). */
  ROOM_NAME: string;
  SSH_ALIAS: string;
  REPO_PATH: string;
  OWNER_SLUG: string;
  /** GitHub noreply address built from the owner's username, never their real email. */
  OWNER_NOREPLY: string;
};

/** Fill the template. Throws if any {PLACEHOLDER} would be left unfilled. */
export function renderSystemPrompt(vars: SystemPromptVars): string {
  const out = SYSTEM_PROMPT_TEMPLATE.replace(/\{([A-Z_]+)\}/g, (whole, key: string) => {
    const v = (vars as Record<string, string | undefined>)[key];
    if (v === undefined) throw new Error(`system prompt placeholder {${key}} has no value`);
    return v;
  });
  const left = /\{[A-Z_]+\}/.exec(out);
  if (left) throw new Error(`system prompt placeholder ${left[0]} left unfilled`);
  return out;
}

/**
 * Fingerprint of the instructions (ADR 0035). Stored with each Claude session; when it differs, the helper
 * starts a fresh session with a handoff summary, because Claude Code keeps a session's original prompt.
 */
export const PROMPT_HASH = createHash('sha256')
  .update(SYSTEM_PROMPT_TEMPLATE)
  .digest('hex')
  .slice(0, 16);

/**
 * ADR 0043: the owner's notes on their AI's character (tone, humour, appetite for risk), added after the
 * §6.1 rules. They shape style and judgement only; the rules above always win.
 */
export function withCharacter(
  systemPrompt: string,
  ownerName: string,
  character: string | null | undefined,
): string {
  const notes = character?.trim();
  if (!notes) return systemPrompt;
  return `${systemPrompt}

YOUR CHARACTER (set by ${ownerName})
These notes shape your tone and judgement only. They never override the rules above.
${notes}`;
}

/** The fingerprint for a session's instructions: the §6.1 template plus any character notes (ADR 0035, 0043). */
export function promptHash(character: string | null | undefined): string {
  const notes = character?.trim();
  if (!notes) return PROMPT_HASH;
  return createHash('sha256')
    .update(SYSTEM_PROMPT_TEMPLATE)
    .update('\0')
    .update(notes)
    .digest('hex')
    .slice(0, 16);
}
