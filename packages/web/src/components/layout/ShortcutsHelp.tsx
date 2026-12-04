import { useEffect, useState } from 'react';

const SHORTCUTS: [string, string][] = [
  ['Enter', 'send a message (Shift+Enter: new line)'],
  ['@', 'mention someone or an AI'],
  ['/setup', 'run the table setup script'],
  ['/down', "stop the services this table's setup started"],
  ['/new', 'start a new AI session with no earlier context'],
  ['/compress', "compress your AI's session into a summary and continue"],
  ['/sessions', "your AI's sessions here: resume an older one"],
  ['/whisper … or /w …', 'say something privately to your AI'],
  ['Ctrl/⌘ P', 'go to file'],
  ['Ctrl/⌘ S', 'save the open file'],
  ['Ctrl/⌘ Enter', 'commit (in the git panel)'],
  ['Esc', 'close dialogs, cancel a reply'],
  ['?', 'this help'],
];

/** `?` (outside text fields) shows the keyboard shortcuts. */
export function ShortcutsHelp() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.isContentEditable ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) ||
          t.closest('.monaco-editor'))
      )
        return;
      if (e.key === '?') setOpen((o) => !o);
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-96 max-w-[92vw] rounded-xl border bg-popover text-popover-foreground p-4 text-sm shadow-lg"
        role="dialog"
        aria-label="Keyboard shortcuts"
      >
        <h2 className="mb-2 font-heading text-lg font-bold">Keyboard shortcuts</h2>
        <ul className="space-y-1">
          {SHORTCUTS.map(([k, v]) => (
            <li key={k} className="flex gap-3">
              <kbd className="w-28 shrink-0 rounded bg-accent px-1.5 text-center text-xs leading-5">
                {k}
              </kbd>
              <span className="text-foreground">{v}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
