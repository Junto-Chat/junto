import { create } from 'zustand';

/** An unsent message, per table: kept when you switch tables and across reloads (this browser only). */
export type Draft = { text: string; picks: { label: string; token: string }[] };

const KEY = 'junto.drafts';

function load(): Record<string, Draft> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    return raw && typeof raw === 'object' ? (raw as Record<string, Draft>) : {};
  } catch {
    return {};
  }
}

type State = {
  drafts: Record<string, Draft>;
  /** Save (or, when the text is blank, forget) a table's draft. */
  save: (tableId: string, draft: Draft) => void;
};

export const useDrafts = create<State>((set, get) => ({
  drafts: typeof localStorage === 'undefined' ? {} : load(),
  save(tableId, draft) {
    const cur = get().drafts;
    const blank = draft.text.trim() === '';
    if (blank && !cur[tableId]) return;
    const prev = cur[tableId];
    if (!blank && prev && prev.text === draft.text && prev.picks === draft.picks) return;
    const drafts = { ...cur };
    if (blank) delete drafts[tableId];
    else drafts[tableId] = draft;
    set({ drafts });
    try {
      localStorage.setItem(KEY, JSON.stringify(drafts));
    } catch {
      // storage full or disabled: the draft still lives for this tab
    }
  },
}));
