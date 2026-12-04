import type { GitFile } from '@junto/shared';
import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useApp } from '../../stores/app';
import { useGit } from '../../stores/git';
import { GitHubConnect } from './GitHubConnect';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  GitCommitHorizontal,
  LoaderCircle,
  Minus,
  Plus,
  RefreshCw,
  Undo2,
} from 'lucide-react';
import { Button } from '../ui/button';
import { Select, Textarea } from '../ui/form';

const NETWORK_ICON = {
  fetch: <RefreshCw />,
  pull: <ArrowDownToLine />,
  push: <ArrowUpFromLine />,
} as const;

const label = (f: GitFile, staged: boolean) => {
  const c = staged ? f.index : f.worktree;
  return { M: 'M', A: 'A', D: 'D', R: 'R', C: 'C', U: 'U', '?': 'U', T: 'T' }[c] ?? c;
};
const colour = (c: string) =>
  c === 'A' || c === 'U'
    ? 'text-success'
    : c === 'D'
      ? 'text-destructive'
      : c === 'R'
        ? 'text-info'
        : 'text-warning';

export function GitPanel({ tableId }: { tableId: string }) {
  const g = useGit((s) => s.tables[tableId]);
  const github = useGit((s) => s.github);
  const table = useApp((s) => s.tables.find((r) => r.id === tableId));
  const { refresh, refreshGitHub, run, showDiff, openCommit } = useGit.getState();
  const [message, setMessage] = useState('');
  const [connectOpen, setConnectOpen] = useState(false);

  useEffect(() => {
    void refresh(tableId);
    void refreshGitHub();
  }, [tableId, refresh, refreshGitHub]);

  if (!g?.status) {
    return (
      <div className="p-3 text-sm text-muted-foreground">{g?.error ?? 'Loading git status…'}</div>
    );
  }
  const s = g.status;
  const staged = s.files.filter(
    (f) => f.kind !== 'untracked' && f.index !== '.' && f.index !== '?',
  );
  const changes = s.files.filter((f) => f.kind !== 'untracked' && f.worktree !== '.');
  const untracked = s.files.filter((f) => f.kind === 'untracked');
  const busy = g.busy;
  const canNetwork = !!github?.connected && !!table?.remoteUrl;
  const networkHint = !table?.remoteUrl
    ? 'Set the GitHub remote in table settings first'
    : !github?.connected
      ? 'Connect GitHub first'
      : undefined;
  const dirty = s.files.length > 0;

  const commit = () => {
    if (!message.trim()) return;
    void run(tableId, 'commit', () => api.gitCommit(tableId, message.trim())).then(
      (ok) => ok && setMessage(''),
    );
  };
  const switchBranch = (name: string) => {
    if (name === '__new__') {
      const n = prompt('New branch name');
      if (n?.trim())
        void run(tableId, 'branch', async () => {
          await api.gitCreateBranch(tableId, n.trim());
          await api.gitCheckout(tableId, n.trim());
        });
      return;
    }
    if (
      dirty &&
      !confirm(
        'You have uncommitted changes. Switch branch anyway? Git refuses if they would be overwritten.',
      )
    )
      return;
    void run(tableId, 'checkout', () => api.gitCheckout(tableId, name));
  };

  const fileRow = (f: GitFile, kind: 'staged' | 'working' | 'untracked') => {
    const c = label(f, kind === 'staged');
    return (
      <li
        key={`${kind}:${f.path}`}
        className="group flex items-center gap-1 rounded-md px-2 py-1 hover:bg-accent/60"
      >
        <button
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          onClick={() =>
            void showDiff(tableId, { kind: kind === 'staged' ? 'staged' : 'working', path: f.path })
          }
          title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}
        >
          <span className={`w-3 shrink-0 font-mono text-xs ${colour(c)}`}>{c}</span>
          <span className="truncate">{f.path}</span>
        </button>
        <span className="hidden gap-0.5 group-hover:flex">
          {kind === 'staged' ? (
            <button
              className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground"
              title="Unstage"
              onClick={() => void run(tableId, 'unstage', () => api.gitUnstage(tableId, [f.path]))}
            >
              <Minus className="size-3.5" />
            </button>
          ) : (
            <>
              <button
                className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-destructive"
                title="Discard"
                onClick={() =>
                  confirm(
                    `Discard ${kind === 'untracked' ? 'and delete ' : 'changes to '}${f.path}?`,
                  ) && void run(tableId, 'discard', () => api.gitDiscard(tableId, f.path))
                }
              >
                <Undo2 className="size-3.5" />
              </button>
              <button
                className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground"
                title="Stage"
                onClick={() => void run(tableId, 'stage', () => api.gitStage(tableId, [f.path]))}
              >
                <Plus className="size-3.5" />
              </button>
            </>
          )}
        </span>
      </li>
    );
  };

  const section = (
    title: string,
    files: GitFile[],
    kind: 'staged' | 'working' | 'untracked',
    action?: { label: string; fn: () => void },
  ) =>
    files.length > 0 && (
      <section>
        <div className="flex items-center px-3 pt-3 pb-1 font-sans text-[12px] font-semibold text-muted-foreground">
          {title} <span className="ml-1 font-sans font-normal">({files.length})</span>
          {action && (
            <Button
              variant="ghost"
              size="xs"
              className="ml-auto h-6 font-sans font-normal"
              onClick={action.fn}
            >
              {action.label}
            </Button>
          )}
        </div>
        <ul className="px-1">{files.map((f) => fileRow(f, kind))}</ul>
      </section>
    );

  return (
    <div className="flex h-full flex-col overflow-hidden text-sm">
      <div className="@container space-y-2 border-b border-border p-3">
        <div className="flex items-center gap-2">
          <Select
            aria-label="Branch"
            value={s.branch ?? ''}
            onChange={(e) => switchBranch(e.target.value)}
            className="h-8 flex-1 font-mono text-xs"
            disabled={!!busy}
          >
            {s.detached && <option value="">(detached HEAD)</option>}
            {s.branch && !g.branches?.branches.some((b) => b.name === s.branch) && (
              <option value={s.branch}>{s.branch}</option>
            )}
            {g.branches?.branches.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
                {b.remoteOnly ? ' (origin)' : ''}
              </option>
            ))}
            <option value="__new__">+ New branch…</option>
          </Select>
          {s.remoteBranch && (
            <span
              className="shrink-0 text-xs text-muted-foreground"
              title={`compared with ${s.remoteBranch}`}
            >
              ↑{s.ahead} ↓{s.behind}
            </span>
          )}
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {(['fetch', 'pull', 'push'] as const).map((op) => (
            <Button
              key={op}
              variant="outline"
              size="xs"
              disabled={!canNetwork || !!busy}
              title={networkHint ?? `${op} as @${github?.githubLogin}`}
              aria-label={op}
              onClick={() => void run(tableId, op, () => api.gitNetwork(tableId, op))}
              className="h-8 capitalize"
            >
              {busy === op ? <LoaderCircle className="animate-spin" /> : NETWORK_ICON[op]}
              {/* Words only when there's room; icons alone in a narrow panel. */}
              <span className="hidden @[16rem]:inline">{op}</span>
            </Button>
          ))}
        </div>
        {github && (!github.connected || github.needsReconnect) && (
          <Button
            variant="secondary"
            size="xs"
            className="h-8 w-full"
            onClick={() => setConnectOpen(true)}
          >
            {github.needsReconnect ? 'Reconnect GitHub' : 'Connect GitHub to push, pull and fetch'}
          </Button>
        )}
        {g.notice && <div className="text-xs text-success">{g.notice}</div>}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {s.files.length === 0 && (
          <div className="px-3 pt-4 text-xs text-muted-foreground">No changes.</div>
        )}
        {section('Staged', staged, 'staged', {
          label: 'Unstage all',
          fn: () =>
            void run(tableId, 'unstage', () =>
              api.gitUnstage(
                tableId,
                staged.map((f) => f.path),
              ),
            ),
        })}
        {section('Changes', changes, 'working', {
          label: 'Stage all',
          fn: () =>
            void run(tableId, 'stage', () =>
              api.gitStage(
                tableId,
                changes.map((f) => f.path),
              ),
            ),
        })}
        {section('Untracked', untracked, 'untracked', {
          label: 'Stage all',
          fn: () =>
            void run(tableId, 'stage', () =>
              api.gitStage(
                tableId,
                untracked.map((f) => f.path),
              ),
            ),
        })}

        <section className="mt-3 border-t border-border pt-3">
          <div className="px-3 pb-1 font-sans text-[12px] font-semibold text-muted-foreground">
            History
          </div>
          {g.log?.length === 0 && (
            <div className="px-3 pt-1 text-xs text-muted-foreground">No commits yet.</div>
          )}
          <ul className="px-1">
            {g.log?.map((c) => (
              <li key={c.sha}>
                <button
                  onClick={() =>
                    void openCommit(tableId, g.openCommit?.sha === c.sha ? null : c.sha)
                  }
                  className="w-full rounded-md px-2 py-1.5 text-left hover:bg-accent/60"
                  title={`${c.sha}\n${c.authorName} <${c.authorEmail}>`}
                >
                  <div className="truncate">{c.subject}</div>
                  <div className="text-xs text-muted-foreground">
                    {c.sha.slice(0, 7)} · {c.authorName} ·{' '}
                    {new Date(c.time).toLocaleString([], {
                      dateStyle: 'short',
                      timeStyle: 'short',
                    })}
                  </div>
                </button>
                {g.openCommit?.sha === c.sha && (
                  <ul className="pb-1">
                    {g.openCommit.files.map((f) => (
                      <li key={f.path}>
                        <button
                          className="flex w-full items-center gap-2 rounded-md py-1 pl-5 pr-2 text-left text-xs hover:bg-accent/60"
                          onClick={() =>
                            void showDiff(tableId, {
                              kind: 'commit',
                              sha: c.sha,
                              path: f.path,
                              from: f.origPath,
                            })
                          }
                        >
                          <span className={`w-3 font-mono ${colour(f.status)}`}>{f.status}</span>
                          <span className="truncate">{f.path}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </section>
      </div>

      <div className="space-y-2 border-t border-border p-3">
        <Textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && commit()}
          placeholder={staged.length ? 'Commit message (Ctrl/⌘-Enter)' : 'Stage changes to commit'}
          rows={2}
          className="min-h-14 resize-none text-xs"
        />
        <Button
          size="sm"
          onClick={commit}
          disabled={!staged.length || !message.trim() || !!busy}
          className="w-full"
        >
          <GitCommitHorizontal />
          {busy === 'commit'
            ? 'Committing…'
            : `Commit ${staged.length} file${staged.length === 1 ? '' : 's'}`}
        </Button>
      </div>
      {connectOpen && <GitHubConnect onClose={() => setConnectOpen(false)} />}
    </div>
  );
}
