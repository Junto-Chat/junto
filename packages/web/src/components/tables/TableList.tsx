import { Archive, PencilLine, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { cn } from '../../lib/cn';
import { buttonClass } from '../ui/button';
import { useApp } from '../../stores/app';
import { useDrafts } from '../../stores/drafts';
import { TableIcon } from './TableIcon';
import { TableActivity } from './TableActivity';

export function TableList() {
  const tables = useApp((s) => s.tables);
  const currentTableId = useApp((s) => s.currentTableId);
  const selectTable = useApp((s) => s.selectTable);
  const createTable = useApp((s) => s.createTable);
  const showArchived = useApp((s) => s.showArchived);
  const setShowArchived = useApp((s) => s.setShowArchived);
  const setError = useApp((s) => s.setError);
  const drafts = useDrafts((s) => s.drafts);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [cloneUrl, setCloneUrl] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    createTable(name.trim(), cloneUrl.trim() || undefined)
      .then(() => {
        setName('');
        setCloneUrl('');
        setCreating(false);
      })
      .catch((err: unknown) => setError(String(err)));
  };

  return (
    <section className="pt-3">
      <div className="flex items-center justify-between px-2 pb-1">
        <h2 className="font-sans text-[13px] font-semibold text-muted-foreground">Tables</h2>
        <div className="flex items-center gap-0.5">
          <button
            className={cn(
              'flex size-6 items-center justify-center rounded-md hover:bg-sidebar-accent hover:text-sidebar-foreground',
              showArchived ? 'bg-sidebar-accent text-sidebar-foreground' : 'text-muted-foreground',
            )}
            onClick={() => void setShowArchived(!showArchived)}
            title={showArchived ? 'Hide archived tables' : 'Show archived tables'}
            aria-label="Show archived"
            aria-pressed={showArchived}
          >
            <Archive className="size-4" />
          </button>
          <button
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
            onClick={() => setCreating((v) => !v)}
            title="New table"
            aria-label="New table"
          >
            <Plus className="size-4" />
          </button>
        </div>
      </div>
      {creating && (
        <form
          onSubmit={submit}
          className="space-y-1.5 rounded-lg border bg-background p-2 mx-1 mb-2"
        >
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setCreating(false)}
            placeholder="Table name"
            maxLength={100}
            className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
          />
          <input
            value={cloneUrl}
            onChange={(e) => setCloneUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setCreating(false)}
            placeholder="Clone https://github.com/… (optional)"
            className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
          />
          <button type="submit" className={cn(buttonClass('default', 'xs'), 'w-full')}>
            {cloneUrl.trim() ? 'Create and clone' : 'Create with empty repo'}
          </button>
        </form>
      )}
      <ul className="space-y-0.5">
        {tables.map((r) => (
          <li key={r.id}>
            <button
              onClick={() => selectTable(r.id)}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm',
                r.id === currentTableId
                  ? 'bg-sidebar-accent font-medium text-sidebar-foreground'
                  : 'text-sidebar-foreground/80 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground',
                r.archived && 'italic opacity-60',
              )}
            >
              <TableIcon table={r} className="size-[1em]" markClassName="text-muted-foreground" />
              <span
                className={cn(
                  'min-w-0 truncate',
                  r.unreadCount > 0 && 'font-semibold text-sidebar-foreground',
                )}
              >
                {r.name}
              </span>
              {drafts[r.id] && r.id !== currentTableId && (
                <PencilLine
                  className="size-3.5 shrink-0 text-muted-foreground"
                  aria-label="Unsent draft"
                >
                  <title>Unsent draft</title>
                </PencilLine>
              )}
              {/* Right after the name: who's thinking, running or typing at this table. */}
              <TableActivity tableId={r.id} />
              <span className="flex-1" />
              {r.hasUnreadMention && (
                <span className="rounded-full bg-brand px-1.5 text-xs font-bold text-brand-foreground">
                  @
                </span>
              )}
              {r.unreadCount > 0 && !r.hasUnreadMention && (
                <span className="min-w-5 rounded-full bg-primary px-1.5 text-center text-xs font-medium text-primary-foreground">
                  {r.unreadCount}
                </span>
              )}
            </button>
          </li>
        ))}
        {tables.length === 0 && !creating && (
          <li className="px-2 py-1 text-sm text-muted-foreground">No tables yet.</li>
        )}
      </ul>
    </section>
  );
}
