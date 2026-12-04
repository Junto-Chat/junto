import { FolderCode, Lock, Menu, PanelLeft, Settings2 } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useApp } from '../../stores/app';
import { SeatsMark } from '../brand/Logo';
import { TableIcon } from '../tables/TableIcon';
import { Button } from '../ui/button';

/** The main card's header (shadcn dashboard style): sidebar toggle, the table, and quick actions. */
export function AppHeader({
  mobile,
  onToggleSidebar,
  onToggleWorkspace,
  workspaceOpen,
}: {
  mobile: boolean;
  onToggleSidebar: () => void;
  onToggleWorkspace: () => void;
  workspaceOpen: boolean;
}) {
  const table = useApp((s) => s.tables.find((r) => r.id === s.currentTableId));

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-2 md:px-4">
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onToggleSidebar}
          aria-label={mobile ? 'Open menu' : 'Toggle sidebar'}
          title={mobile ? 'Menu' : 'Toggle sidebar'}
        >
          {mobile ? <Menu /> : <PanelLeft />}
        </Button>
        {mobile && <SeatsMark className="size-6 shrink-0 text-foreground" />}
        <div className="mx-1 hidden h-4 w-px bg-border md:block" />
        {table ? (
          <div className="flex min-w-0 items-center gap-2 text-lg leading-none">
            {/* overflow-visible: the mark's viewBox is cropped tight, so the outer seats get shaved.
                translate-y: centres it between the title's x-height and cap height (measured in Chromium). */}
            <TableIcon
              table={table}
              className="size-[0.9em]"
              markClassName="translate-y-[0.08em] text-muted-foreground"
            />
            <h1 className="truncate py-1 font-sans font-semibold leading-none tracking-tight">
              {table.name}
            </h1>
            {table.archived && (
              <span className="rounded-full border px-2 text-xs text-muted-foreground">
                archived
              </span>
            )}
          </div>
        ) : (
          <span className="text-sm text-muted-foreground">No table selected</span>
        )}
        <div className="ml-auto flex items-center gap-0.5">
          {table && (
            <>
              <Button
                variant="ghost"
                size={mobile ? 'icon-sm' : 'sm'}
                onClick={() => useApp.getState().openSettings('table')}
                aria-label="Table settings"
                title="Table settings"
              >
                <Settings2 />
                {!mobile && <span className="hidden lg:inline">Table settings</span>}
              </Button>
              <Button
                variant="ghost"
                size={mobile ? 'icon-sm' : 'sm'}
                onClick={() => useApp.getState().setWhisperOpen(true)}
                aria-label="Whisper"
                title="Whisper to your AI (private)"
              >
                <Lock />
                {!mobile && <span className="hidden lg:inline">Whisper</span>}
              </Button>
              <Button
                variant="ghost"
                size={mobile ? 'icon-sm' : 'sm'}
                onClick={onToggleWorkspace}
                aria-label="Changes"
                aria-pressed={workspaceOpen}
                title="Changes (files, git, ports)"
                className={cn(workspaceOpen && !mobile && 'bg-accent')}
              >
                <FolderCode />
                {!mobile && <span className="hidden lg:inline">Changes</span>}
              </Button>
            </>
          )}
        </div>
      </header>
    </>
  );
}
