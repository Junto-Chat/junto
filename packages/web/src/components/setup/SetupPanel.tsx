import type { SetupChecklist } from '@junto/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../../api/client';
import { GitHubConnect } from '../git/GitHubConnect';
import { X } from 'lucide-react';
import { Button } from '../ui/button';

/** Everything a person needs green (SPEC F10.4). */
export function allGreen(c: SetupChecklist): boolean {
  return c.helper.ok && c.claude.ok && c.ssh.ok && (c.github.ok || !c.github.configured);
}

function Copyable({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="mt-1 flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded bg-background px-2 py-1 text-xs">
        {text}
      </code>
      <button
        onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
        className="shrink-0 rounded border border-border px-2 py-0.5 text-xs hover:bg-accent"
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </span>
  );
}

function Row({
  ok,
  title,
  detail,
  children,
}: {
  ok: boolean | null;
  title: string;
  detail?: string;
  children?: ReactNode;
}) {
  return (
    <li className="flex gap-3 py-2">
      <span
        className={`mt-0.5 ${ok === null ? 'text-muted-foreground' : ok ? 'text-success' : 'text-destructive'}`}
      >
        {ok === null ? '–' : ok ? '✓' : '✗'}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-sm">{title}</div>
        {detail && <div className="text-xs text-muted-foreground">{detail}</div>}
        {!ok && children}
      </div>
    </li>
  );
}

const ago = (ts: number | null) =>
  ts ? `${Math.max(0, Math.round((Date.now() - ts) / 1000))} s ago` : 'never';

/** The setup checklist panel. Each red row has one fix: a button or a command to copy. */
export function SetupPanel({ onClose }: { onClose: () => void }) {
  const [c, setC] = useState<SetupChecklist | null>(null);
  const [gh, setGh] = useState(false);
  useEffect(() => {
    const load = () =>
      void api
        .setupChecklist()
        .then(setC)
        .catch(() => {});
    load();
    const t = setInterval(load, 5000); // turns green as the helper connects
    return () => clearInterval(t);
  }, []);
  const install = c ? `curl -fsSL ${c.serverUrl}/install.sh | sh` : '';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-[34rem] max-w-full overflow-y-auto rounded-xl border bg-popover text-popover-foreground p-5 shadow-lg"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Setup checklist"
      >
        <div className="mb-2 flex items-center">
          <h2 className="font-heading text-lg font-bold">Setup checklist</h2>
          {c && allGreen(c) && (
            <span className="ml-2 rounded bg-success/20 px-2 text-xs text-success">all set</span>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            className="ml-auto text-muted-foreground"
            aria-label="Close"
          >
            <X />
          </Button>
        </div>
        {!c ? (
          <div className="text-sm text-muted-foreground">Checking…</div>
        ) : (
          <ul className="divide-y divide-border">
            <Row ok title="Tailscale" detail={`You're ${c.tailscale.login} on this tailnet.`} />
            <Row
              ok={c.helper.ok}
              title="Your helper is connected"
              detail={
                c.helper.ok
                  ? `junto ${c.helper.version ?? ''}${c.helper.updateAvailable ? ' (the room server has a newer junto: run junto update)' : ''}`
                  : `Last heartbeat: ${ago(c.helper.lastHeartbeat)}`
              }
            >
              <div className="mt-1 text-xs text-muted-foreground">
                Install it on this laptop (no Node.js needed). If it's installed, start it with{' '}
                <code>junto helper start</code>.
              </div>
              <Copyable text={install} />
            </Row>
            <Row
              ok={c.claude.ok}
              title="Claude Code installed and signed in"
              detail={c.claude.version ? `Claude Code ${c.claude.version}` : undefined}
            >
              <div className="mt-1 text-xs text-muted-foreground">
                Run <code>claude</code> once and sign in, then set the helper up again:
              </div>
              <Copyable text={`junto join ${c.serverUrl}`} />
            </Row>
            <Row
              ok={c.ssh.ok}
              title="SSH to the workspace works"
              detail={c.ssh.checkedAt ? `Checked ${ago(c.ssh.checkedAt)}` : undefined}
            >
              <div className="mt-1 text-xs text-muted-foreground">
                Find out why, with a fix for each problem:
              </div>
              <Copyable text="junto doctor" />
            </Row>
            <Row
              ok={c.github.configured ? c.github.ok : null}
              title="GitHub connected"
              detail={
                c.github.login
                  ? `@${c.github.login}`
                  : c.github.configured
                    ? undefined
                    : "GitHub isn't set up on this server (JUNTO_GITHUB_CLIENT_ID)."
              }
            >
              {c.github.configured && (
                <button
                  onClick={() => setGh(true)}
                  className="mt-1 rounded bg-primary text-primary-foreground px-3 py-1 text-xs font-medium hover:bg-primary/90"
                >
                  Connect GitHub
                </button>
              )}
            </Row>
            {c.host && (
              <>
                <li className="pt-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Room server (host)
                </li>
                <Row
                  ok={c.host.appNode.online}
                  title="Room app online"
                  detail={c.host.appNode.dnsName ?? undefined}
                />
                <Row
                  ok={c.host.workspace.running}
                  title="Workspace container running"
                  detail={
                    c.host.workspace.heartbeatAgeSec !== null
                      ? `Heartbeat ${c.host.workspace.heartbeatAgeSec} s ago · tailnet ${c.host.workspace.tailscaleState ?? '?'}${c.host.workspace.dnsName ? ` · ${c.host.workspace.dnsName}` : ''}`
                      : 'No heartbeat yet'
                  }
                >
                  <Copyable text="junto status" />
                </Row>
                <Row
                  ok={null}
                  title="Resource limits"
                  detail={`app: ${fmtLimits(c.host.limits.app)} · workspace: ${c.host.limits.workspace ? fmtLimits(c.host.limits.workspace) : 'unknown'}`}
                />
                <Row
                  ok={null}
                  title="Snapshots"
                  detail={
                    c.host.snapshots.lastAt
                      ? `Last snapshot ${new Date(c.host.snapshots.lastAt).toLocaleString()}`
                      : 'None yet'
                  }
                />
                {c.host.setupByTable.map((s) => (
                  <Row
                    key={s.table}
                    ok={s.state === 'succeeded' ? true : s.state === 'failed' ? false : null}
                    title={`Setup script: ${s.table}`}
                    detail={s.state}
                  >
                    <div className="mt-1 text-xs text-muted-foreground">
                      See the output in that table's chat, then use Run setup in the workspace pane.
                    </div>
                  </Row>
                ))}
              </>
            )}
          </ul>
        )}
      </div>
      {gh && <GitHubConnect onClose={() => setGh(false)} />}
    </div>
  );
}

function fmtLimits(l: {
  memoryMax: string | null;
  cpuMax: string | null;
  pidsMax: string | null;
}): string {
  const mem =
    l.memoryMax && /^\d+$/.test(l.memoryMax)
      ? `${(Number(l.memoryMax) / 2 ** 30).toFixed(1)} GB`
      : (l.memoryMax ?? '?');
  const cpu =
    l.cpuMax && /^\d+ \d+$/.test(l.cpuMax)
      ? `${(Number(l.cpuMax.split(' ')[0]) / Number(l.cpuMax.split(' ')[1])).toFixed(1)} CPU`
      : (l.cpuMax ?? '?');
  return `${mem}, ${cpu}, ${l.pidsMax ?? '?'} pids`;
}
