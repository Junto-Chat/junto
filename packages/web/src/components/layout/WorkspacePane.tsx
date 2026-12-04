import { formatMention } from '@junto/shared';
import { useEffect, useState } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { api } from '../../api/client';
import { myMainAgent, useApp } from '../../stores/app';
import { useWorkspace } from '../../stores/workspace';
import {
  CircleCheck,
  CircleX,
  Files,
  GitBranch,
  LoaderCircle,
  Play,
  Search,
  Server,
  X,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import { Button } from '../ui/button';
import { DiffView } from '../git/DiffView';
import { GitPanel } from '../git/GitPanel';
import { EditorArea } from '../workspace/EditorArea';
import { FileTree } from '../workspace/FileTree';
import { ServiceLogs, ServicesList, type SelectedService } from '../workspace/Services';
import { QuickOpen } from '../workspace/QuickOpen';

/** Run setup's icon: the last run's state, or a plain play icon before the first run. */
function SetupIcon({ state }: { state?: string }) {
  if (state === 'requested' || state === 'running')
    return <LoaderCircle className="animate-spin" />;
  if (state === 'succeeded') return <CircleCheck className="text-success" />;
  if (state === 'failed') return <CircleX className="text-destructive" />;
  return <Play />;
}

export function WorkspacePane({
  mobile = false,
  onClose,
}: { mobile?: boolean; onClose?: () => void } = {}) {
  const table = useApp((s) => s.tables.find((r) => r.id === s.currentTableId));
  const setup = useWorkspace((s) => (table ? s.tables[table.id]?.setup : null));
  const portsVersion = useApp((s) => s.portsVersion);
  const { ensureTable, setQuickOpen, refreshSetup } = useWorkspace.getState();
  const ready = table?.repoStatus === 'ready';
  const [tab, setTab] = useState<'files' | 'git' | 'services'>('files');
  const [service, setService] = useState<SelectedService | null>(null);

  useEffect(() => {
    if (table && ready) ensureTable(table.id);
  }, [table, ready, ensureTable]);

  if (!table) return <div className="h-full bg-background" />;

  const runSetup = () => {
    api
      .runSetup(table.id)
      .then(() => refreshSetup(table.id))
      .catch((err: unknown) =>
        useApp.getState().setError(err instanceof Error ? err.message : String(err)),
      );
  };

  return (
    <div className="flex h-full flex-col bg-background">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3 text-sm">
        <div
          className="inline-flex h-8 items-center rounded-lg bg-muted p-0.5 text-xs"
          role="tablist"
          aria-label="Workspace view"
        >
          {(['files', 'git', 'services'] as const).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 capitalize transition-colors',
                tab === t
                  ? 'bg-background font-medium text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t === 'files' ? (
                <Files className="size-3.5" />
              ) : t === 'git' ? (
                <GitBranch className="size-3.5" />
              ) : (
                <Server className="size-3.5" />
              )}
              {t}
            </button>
          ))}
        </div>
        <code
          className="hidden truncate text-xs text-muted-foreground sm:block"
          title={table.repoPath}
        >
          {table.slug}
        </code>
        <div className="ml-auto flex items-center gap-1">
          {ready && (
            <>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setQuickOpen(true)}
                title="Go to file (Ctrl/⌘-P)"
              >
                <Search />
                <span className={cn(mobile && 'sr-only')}>Go to file</span>
              </Button>
              {setup?.hasScript && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={runSetup}
                  title="Run .junto/setup.sh in the workspace"
                >
                  <SetupIcon state={setup.lastRun?.state} />
                  <span className={cn(mobile && 'sr-only')}>Run setup</span>
                </Button>
              )}
            </>
          )}
          {onClose && (
            <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close workspace">
              <X />
            </Button>
          )}
        </div>
      </header>
      {table.repoStatus === 'cloning' && (
        <div className="p-4 text-sm text-muted-foreground">
          Cloning the repo… progress is posted in the chat.
        </div>
      )}
      {table.repoStatus === 'error' && (
        <div className="p-4 text-sm text-destructive">
          The repo couldn't be prepared. See the chat for details.
        </div>
      )}
      {ready && setup && !setup.hasScript && <SetupScriptBanner tableId={table.id} />}
      {ready && (
        <>
          <Group orientation={mobile ? 'vertical' : 'horizontal'} className="min-h-0 flex-1">
            <Panel defaultSize={mobile ? '40%' : '32%'} minSize="15%">
              {tab === 'files' ? (
                <FileTree tableId={table.id} />
              ) : tab === 'git' ? (
                <GitPanel tableId={table.id} />
              ) : (
                <ServicesList
                  tableId={table.id}
                  version={portsVersion}
                  selected={service?.port ?? null}
                  onSelect={setService}
                />
              )}
            </Panel>
            <Separator className={cn(mobile ? 'h-px' : 'w-px', 'bg-border hover:bg-brand')} />
            <Panel minSize="30%">
              {tab === 'files' ? (
                <EditorArea tableId={table.id} />
              ) : tab === 'git' ? (
                <DiffView tableId={table.id} />
              ) : (
                <ServiceLogs key={service?.port ?? 'none'} tableId={table.id} service={service} />
              )}
            </Panel>
          </Group>
          <QuickOpen tableId={table.id} />
        </>
      )}
    </div>
  );
}

const SETUP_REQUEST =
  'Please create .junto/setup.sh for this repo: inspect pyproject.toml / requirements.txt / package.json / ' +
  "docker-compose.yml / Dockerfile, install what's needed, keep it idempotent, start services under /home/dev, " +
  'and list anything that needs real Docker.';

/** SPEC F11: no setup script yet → offer to ask your AI for one (prefills the composer). */
function SetupScriptBanner({ tableId }: { tableId: string }) {
  const me = useApp((s) => s.me);
  if (!me) return null;
  const ask = () => {
    // ADR 0045: your main agent here.
    const main = myMainAgent(useApp.getState(), tableId);
    const label = `@${main?.name ?? me.aiName}`;
    useApp.getState().setDraft({
      tableId,
      nonce: Date.now(),
      text: `${label} ${SETUP_REQUEST}`,
      picks: [{ label, token: formatMention('ai', main?.id ?? me.id) }],
    });
  };
  return (
    <div className="flex flex-wrap items-center gap-2 border-b bg-ai/10 px-3 py-2 text-xs">
      <span>
        No <code>.junto/setup.sh</code> yet.
      </span>
      <button
        onClick={ask}
        className="ml-auto inline-flex items-center gap-1.5 rounded-md bg-ai/15 px-2 py-1 font-medium text-ai hover:bg-ai/25"
      >
        Ask my AI to create a setup script
      </button>
    </div>
  );
}
