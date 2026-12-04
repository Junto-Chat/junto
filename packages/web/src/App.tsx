import { useCallback, useEffect, useRef, useState } from 'react';
import { Group, Panel, Separator, type PanelImperativeHandle } from 'react-resizable-panels';
import { api } from './api/client';
import { startSocket } from './api/ws';
import { ChatView } from './components/chat/ChatView';
import { Sidebar } from './components/layout/Sidebar';
import { setOpenFileHandler } from './components/chat/MessageItem';
import { WorkspacePane } from './components/layout/WorkspacePane';
import { TABLE_PATH, useApp } from './stores/app';
import { useGit } from './stores/git';
import { useWorkspace } from './stores/workspace';
import { notifyFor, updateTitle } from './lib/notify';
import { ping, primeSound, shouldPing } from './lib/sound';
import { ShortcutsHelp } from './components/layout/ShortcutsHelp';
import { SettingsDialog } from './components/settings/SettingsDialog';
import { AppHeader } from './components/layout/AppHeader';
import { Sheet } from './components/ui/sheet';
import { SeatsMark } from './components/brand/Logo';
import { useIsMobile } from './lib/use-media';
import { cn } from './lib/cn';
import './lib/theme';

/** How long an error toast stays before it dismisses itself. */
const ERROR_TOAST_MS = 6000;
/** The web build this tab loaded with (ADR 0044); a different one after a reconnect means a deploy. */
let loadedBuild: string | null = null;

export function App() {
  const me = useApp((s) => s.me);
  const error = useApp((s) => s.error);
  const socket = useApp((s) => s.socket);
  const setError = useApp((s) => s.setError);
  const settingsTab = useApp((s) => s.settingsTab);
  const openSettings = useApp((s) => s.openSettings);
  // Errors clear themselves once the app is up; a failed first load stays (nothing else is on screen).
  useEffect(() => {
    if (!error || !me) return;
    const t = setTimeout(() => {
      if (useApp.getState().error === error) setError(null);
    }, ERROR_TOAST_MS);
    return () => clearTimeout(t);
  }, [error, me, setError]);
  // ADR 0044: after a deploy the tab reconnects but keeps running the old app; offer a reload.
  const [updated, setUpdated] = useState(false);
  useEffect(() => {
    if (socket !== 'open') return;
    api
      .buildInfo()
      .then(({ id }) => {
        if (loadedBuild === null) loadedBuild = id;
        else if (id !== loadedBuild) setUpdated(true);
      })
      .catch(() => {});
  }, [socket]);
  const workspace = useRef<PanelImperativeHandle | null>(null);
  const mobile = useIsMobile();
  const mobileRef = useRef(mobile);
  useEffect(() => {
    mobileRef.current = mobile;
  }, [mobile]);
  const [sidebarOpen, setSidebarOpen] = useState(true); // desktop
  const [navOpen, setNavOpen] = useState(false); // mobile sheet
  const [wsOpen, setWsOpen] = useState(false); // mobile sheet
  const [wsExpanded, setWsExpanded] = useState(true); // desktop panel
  // Picking a table on a phone closes the menu.
  useEffect(
    () =>
      useApp.subscribe((s, prev) => {
        if (s.currentTableId !== prev.currentTableId) setNavOpen(false);
      }),
    [],
  );
  /** Show the workspace: expand the panel on desktop, open the sheet on a phone. */
  const showWorkspace = useCallback(() => {
    if (mobileRef.current) setWsOpen(true);
    else workspace.current?.expand();
  }, []);

  useEffect(() => {
    const s = useApp.getState();
    primeSound();
    s.bootstrap().catch((err: unknown) => s.setError(`Couldn't load: ${String(err)}`));
    const socket = startSocket({
      onEvent: (e) => {
        useApp.getState().applyEvent(e);
        notifyFor(e);
        if (e.type === 'message.created') {
          const meId = useApp.getState().me?.id;
          if (meId && shouldPing(e.payload.message, meId)) ping();
        }
        if (e.type === 'fs.changed')
          useWorkspace.getState().onFsChanged(e.payload.tableId, e.payload.paths);
        // The git panel refreshes on git changes, and on file changes (status changes with them).
        if (
          (e.type === 'git.changed' || e.type === 'fs.changed') &&
          useGit.getState().tables[e.payload.tableId]
        ) {
          void useGit.getState().refresh(e.payload.tableId);
        }
        if (
          (e.type === 'message.created' || e.type === 'message.updated') &&
          e.payload.message.meta?.setup
        ) {
          void useWorkspace.getState().refreshSetup(e.payload.message.tableId);
        }
      },
      onStatus: (st) => useApp.getState().setSocketStatus(st),
      onReconnect: () => void useApp.getState().refetchAll(),
    });
    s.setSender((event) => socket.send(event));
    const onPop = () => {
      const slug = TABLE_PATH.exec(location.pathname)?.[1];
      const table = useApp.getState().tables.find((r) => r.slug === slug);
      if (table) useApp.getState().selectTable(table.id);
    };
    window.addEventListener('popstate', onPop);
    // Ctrl/Cmd-P: quick-open. preventDefault, or the browser's print dialog opens.
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'p') {
        const table = useApp
          .getState()
          .tables.find((r) => r.id === useApp.getState().currentTableId);
        if (table?.repoStatus !== 'ready') return;
        e.preventDefault();
        showWorkspace();
        useWorkspace.getState().setQuickOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    // Unread count in the tab title.
    const unsubscribeTitle = useApp.subscribe(updateTitle);
    // File links in chat open the file in the workspace pane.
    setOpenFileHandler((tableId, path, line) => {
      showWorkspace();
      void useWorkspace.getState().openFile(tableId, path, line);
    });
    return () => {
      socket.stop();
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('keydown', onKey);
      unsubscribeTitle();
    };
  }, [showWorkspace]);

  const toggleWorkspace = () => {
    if (mobile) return setWsOpen((v) => !v);
    const p = workspace.current;
    if (!p) return;
    if (p.isCollapsed()) p.expand();
    else p.collapse();
  };

  const banners = (
    <>
      {updated && (
        <div
          role="status"
          className="flex items-center justify-center gap-3 bg-info/15 px-4 py-1.5 text-sm text-foreground"
        >
          Junto was updated.
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-md bg-brand px-2.5 py-0.5 text-xs font-medium text-brand-foreground hover:bg-brand/90"
          >
            Reload
          </button>
        </div>
      )}
      {me && socket !== 'open' && (
        <div className="bg-warning/15 px-4 py-1 text-center text-xs text-warning">
          Reconnecting… live updates are paused.
        </div>
      )}
      {error && (
        <div className="flex items-center gap-3 bg-destructive/10 px-4 py-1.5 text-sm text-destructive">
          {error}
          <button className="ml-auto" onClick={() => setError(null)} aria-label="Dismiss">
            ✕
          </button>
        </div>
      )}
    </>
  );

  if (!me) {
    return (
      <div className="flex h-dvh flex-col bg-sidebar">
        {banners}
        {!error && (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
            <SeatsMark className="size-10 animate-pulse text-foreground" />
            Connecting…
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-dvh overflow-hidden bg-sidebar text-foreground">
      <ShortcutsHelp />
      {settingsTab && (
        <SettingsDialog initialTab={settingsTab} onClose={() => openSettings(null)} />
      )}
      {mobile ? (
        <Sheet
          open={navOpen}
          onClose={() => setNavOpen(false)}
          side="left"
          label="Menu"
          className="w-[85vw] max-w-80 border-sidebar-border"
        >
          <Sidebar />
        </Sheet>
      ) : (
        sidebarOpen && (
          <div className="w-64 shrink-0">
            <Sidebar />
          </div>
        )
      )}
      <main
        className={cn(
          'flex min-w-0 flex-1 flex-col overflow-hidden bg-background',
          !mobile && 'my-2 mr-2 rounded-xl border shadow-sm',
          !mobile && !sidebarOpen && 'ml-2',
        )}
      >
        {banners}
        <AppHeader
          mobile={mobile}
          onToggleSidebar={() => (mobile ? setNavOpen(true) : setSidebarOpen((v) => !v))}
          onToggleWorkspace={toggleWorkspace}
          workspaceOpen={mobile ? wsOpen : wsExpanded}
        />
        <div className="min-h-0 flex-1">
          {mobile ? (
            <ChatView />
          ) : (
            <Group orientation="horizontal" className="h-full">
              <Panel minSize="30%">
                <ChatView />
              </Panel>
              <Separator className="w-px bg-border hover:bg-brand" />
              <Panel
                panelRef={workspace}
                defaultSize="38%"
                minSize="20%"
                collapsible
                collapsedSize="0%"
                onResize={(size) => setWsExpanded(size.asPercentage > 0)}
              >
                <WorkspacePane />
              </Panel>
            </Group>
          )}
        </div>
      </main>
      {mobile && (
        <Sheet
          open={wsOpen}
          onClose={() => setWsOpen(false)}
          side="right"
          label="Workspace"
          className="w-full bg-background"
        >
          <WorkspacePane mobile onClose={() => setWsOpen(false)} />
        </Sheet>
      )}
    </div>
  );
}
