import type { SetupChecklist } from '@junto/shared';
import { Copy, GitBranch, ListChecks, Settings, UserPlus } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../../api/client';
import { cn } from '../../lib/cn';
import { useApp } from '../../stores/app';
import { useGit } from '../../stores/git';
import { Avatar } from '../Avatar';
import { Wordmark } from '../brand/Logo';
import { MemberList } from '../chat/MemberList';
import { GitHubConnect } from '../git/GitHubConnect';
import { TableList } from '../tables/TableList';
import { InviteDialog } from '../setup/InviteDialog';
import { allGreen, SetupPanel } from '../setup/SetupPanel';

function NavItem({
  icon,
  label,
  onClick,
  trailing,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  trailing?: ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-foreground [&_svg]:size-4 [&_svg]:shrink-0"
    >
      {icon}
      <span className="flex-1 truncate">{label}</span>
      {trailing}
    </button>
  );
}

export function Sidebar() {
  const me = useApp((s) => s.me);
  const socket = useApp((s) => s.socket);
  const github = useGit((s) => s.github);
  const [ghOpen, setGhOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [checklist, setChecklist] = useState<SetupChecklist | null>(null);
  // The checklist shows itself (non-blocking) until everything is green (SPEC F10.4).
  useEffect(() => {
    const load = () =>
      void api
        .setupChecklist()
        .then(setChecklist)
        .catch(() => {});
    load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [setupOpen]);
  const done = checklist
    ? [
        true,
        checklist.helper.ok,
        checklist.claude.ok,
        checklist.ssh.ok,
        checklist.github.ok || !checklist.github.configured,
      ].filter(Boolean).length
    : 0;
  useEffect(() => {
    void useGit.getState().refreshGitHub();
  }, []);
  const ghOk = !!github?.connected && !github.needsReconnect;

  return (
    <aside className="flex h-full flex-col overflow-hidden bg-sidebar text-sidebar-foreground">
      <header className="flex items-center gap-2 px-4 pb-2 pt-4">
        <div className="min-w-0">
          <Wordmark className="h-7 text-sidebar-foreground" />
        </div>
        <span
          className={cn(
            'ml-auto size-2 shrink-0 self-start mt-2 rounded-full',
            socket === 'open'
              ? 'bg-success'
              : socket === 'connecting'
                ? 'bg-warning'
                : 'bg-destructive',
          )}
          title={`live updates: ${socket}`}
        />
      </header>

      <div className="space-y-2 px-3 pt-2">
        {checklist && !allGreen(checklist) && (
          <button
            onClick={() => setSetupOpen(true)}
            className="flex w-full items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-left text-xs text-warning hover:bg-warning/15"
          >
            <ListChecks className="size-4 shrink-0" />
            Setup: {done}/5 done. Open the checklist
          </button>
        )}
        {checklist?.helper.updateAvailable && (
          // Not part of "setup done": a rebuilt room server can need a newer helper at any time.
          <div
            role="status"
            className="space-y-1.5 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-xs"
          >
            <div>The room server was updated. Update your helper on the laptop where it runs:</div>
            <button
              onClick={() => void navigator.clipboard.writeText('junto update')}
              title="Copy"
              className="inline-flex items-center gap-1.5 rounded-md border bg-background px-2 py-0.5 font-mono hover:bg-accent"
            >
              junto update
              <Copy className="size-3 text-muted-foreground" />
            </button>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <TableList />
        <MemberList />
      </div>

      <footer className="space-y-0.5 border-t border-sidebar-border px-2 py-2">
        <NavItem
          icon={<GitBranch />}
          label={
            github?.connected
              ? `GitHub: @${github.githubLogin}${github.needsReconnect ? ' (reconnect)' : ''}`
              : 'Connect GitHub'
          }
          onClick={() => setGhOpen(true)}
          trailing={
            <span
              className={cn(
                'size-1.5 rounded-full',
                ghOk ? 'bg-success' : 'bg-muted-foreground/40',
              )}
            />
          }
        />
        <NavItem icon={<ListChecks />} label="Setup" onClick={() => setSetupOpen(true)} />
        <NavItem icon={<UserPlus />} label="Invite" onClick={() => setInviteOpen(true)} />
        <NavItem
          icon={<Settings />}
          label="Settings"
          onClick={() => useApp.getState().openSettings('profile')}
        />
        {me && (
          <div className="mt-1.5 flex items-center gap-2.5 rounded-lg px-2 py-1.5">
            <Avatar name={me.displayName} url={me.avatarUrl} size={32} />
            <div className="min-w-0 leading-tight">
              <div className="truncate text-sm font-medium">{me.displayName}</div>
              <div className="truncate text-xs text-muted-foreground" title={me.login}>
                {me.login}
              </div>
            </div>
          </div>
        )}
      </footer>
      {ghOpen && <GitHubConnect onClose={() => setGhOpen(false)} />}
      {setupOpen && <SetupPanel onClose={() => setSetupOpen(false)} />}
      {inviteOpen && <InviteDialog onClose={() => setInviteOpen(false)} />}
    </aside>
  );
}
