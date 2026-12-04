import { formatMention, type Agent, type MentionKind, type PublicUser } from '@junto/shared';

export type MentionCandidate = {
  kind: MentionKind;
  userId: string;
  label: string;
  /** `@AIs`: every AI opted in at the table, for an AI conversation (ADR 0033). Inserted as text. */
  all?: true;
};

const ALL_AIS: MentionCandidate = { kind: 'ai', userId: '*', label: 'AIs', all: true };
export type MentionPick = { label: string; token: string };

/**
 * Humans and their AIs, in the order the popover shows them: each person, then their agents (ADR 0045;
 * without an agents list, each person's one AI).
 */
export function mentionCandidates(
  users: PublicUser[],
  query: string,
  agents: Agent[] = [],
): MentionCandidate[] {
  const q = query.toLowerCase();
  const all = users.flatMap((u): MentionCandidate[] => {
    const own = agents.filter((a) => a.ownerId === u.id);
    return [
      { kind: 'user', userId: u.id, label: u.displayName },
      ...(own.length > 0
        ? own.map((a): MentionCandidate => ({ kind: 'ai', userId: a.id, label: a.name }))
        : [{ kind: 'ai' as const, userId: u.id, label: u.aiName }]),
    ];
  });
  const matches = all.filter((c) => c.label.toLowerCase().includes(q));
  return ('ais'.startsWith(q) && q.length > 0 ? [ALL_AIS, ...matches] : matches).slice(0, 8);
}

/** Only the author's agents can be tagged in a whisper. */
export function whisperMentionCandidates(
  ownerId: string | undefined,
  query: string,
  agents: Agent[],
): MentionCandidate[] {
  const q = query.toLowerCase();
  return agents
    .filter((a) => a.ownerId === ownerId && a.name.toLowerCase().includes(q))
    .map((a) => ({ kind: 'ai', userId: a.id, label: a.name }));
}

/** If the caret sits right after `@query`, return the query and where the `@` is. */
export function findMentionQuery(
  text: string,
  caret: number,
): { query: string; start: number } | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([^\s@]{0,30})$/.exec(before);
  if (!m) return null;
  return { query: m[2]!, start: caret - m[2]!.length - 1 };
}

/** Replace `@query` at `start` with `@Label `, returning the new text, caret and pick. */
export function insertMention(
  text: string,
  start: number,
  caret: number,
  c: MentionCandidate,
): { text: string; caret: number; pick: MentionPick } {
  const inserted = `@${c.label} `;
  return {
    text: text.slice(0, start) + inserted + text.slice(caret),
    caret: start + inserted.length,
    pick: { label: `@${c.label}`, token: c.all ? '@AIs' : formatMention(c.kind, c.userId) },
  };
}

/** On send, swap the inserted `@Label`s for their tokens (ADR 0007). Longest labels first. */
export function applyPicks(text: string, picks: MentionPick[]): string {
  const unique = [...new Map(picks.map((p) => [p.label, p])).values()].sort(
    (a, b) => b.label.length - a.label.length,
  );
  let out = text;
  for (const p of unique) out = out.split(p.label).join(p.token);
  return out;
}
