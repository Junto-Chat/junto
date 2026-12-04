import { describePort, type Served, type TablePorts } from '@junto/shared';
import { Copy, ExternalLink, Globe, Lock, ScrollText } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { cn } from '../../lib/cn';

type Ports = TablePorts & { stale: boolean };
type Entry = TablePorts['ports'][number];
export type SelectedService = { port: number; name: string };

/**
 * The Services tab (SPEC F8): what's running in the workspace, this table's first, by name. Web services
 * open in a new tab (via their `tailscale serve` https address when there is one); others copy host:port.
 * Click a service, or its logs icon, to see its recent output on the right. Everything here comes from the
 * AI-controlled workspace: display data only, escaped by React.
 */
export function ServicesList({
  tableId,
  version,
  selected,
  onSelect,
}: {
  tableId: string;
  version: number;
  selected: number | null;
  onSelect: (s: SelectedService) => void;
}) {
  const [ports, setPorts] = useState<Ports | null>(null);
  useEffect(() => {
    void api
      .ports(tableId)
      .then((r) => setPorts({ ...r, stale: r.ts === null || Date.now() - r.ts > 30_000 }))
      .catch(() => setPorts(null));
  }, [tableId, version]);
  if (!ports) return <div className="p-3 text-xs text-muted-foreground">Loading services…</div>;
  const mine = ports.ports.filter((p) => p.inTable);
  const others = ports.ports.filter((p) => !p.inTable);
  const servedFor = (port: number) => ports.served.filter((s) => s.targetPort === port);
  const listed = new Set(ports.ports.map((p) => p.port));
  const servedAlone = ports.served.filter(
    (s) => s.targetPort === null || !listed.has(s.targetPort),
  );
  const row = (p: Entry) => (
    <ServiceRow
      key={p.port}
      p={p}
      host={ports.workspaceHost}
      served={servedFor(p.port)}
      active={selected === p.port}
      onSelect={onSelect}
    />
  );
  return (
    <div className="h-full overflow-y-auto p-2 text-xs">
      {ports.stale && (
        <div className="mb-2 px-1 text-warning">
          The workspace isn't reporting services right now.
        </div>
      )}
      <Section title="This table">
        {mine.length === 0 ? (
          <li className="px-1 py-1 text-muted-foreground">Nothing running for this table.</li>
        ) : (
          mine.map(row)
        )}
      </Section>
      {(others.length > 0 || servedAlone.length > 0) && (
        <Section title="Other services in the workspace">
          {others.map(row)}
          {servedAlone.map((s) => (
            <ServedRow key={s.url} s={s} />
          ))}
        </Section>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-3">
      <h3 className="px-1 pb-1 font-sans text-[12px] font-semibold text-muted-foreground">
        {title}
      </h3>
      <ul className="space-y-0.5">{children}</ul>
    </section>
  );
}

function ServiceRow({
  p,
  host,
  served,
  active,
  onSelect,
}: {
  p: Entry;
  host: string;
  served: Served[];
  active: boolean;
  onSelect: (s: SelectedService) => void;
}) {
  const info = describePort(p);
  const [copied, setCopied] = useState(false);
  // A `tailscale serve` https address beats the plain port: a real certificate, and it works even when
  // the server only listens on localhost.
  const https = served.find((s) => s.kind === 'https');
  const address = https ? https.url.replace(/^https:\/\//, '').replace(/\/$/, '') : `:${p.port}`;
  const where = `${host}:${p.port}`;
  const select = () => onSelect({ port: p.port, name: info.name });
  const iconBtn =
    'flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground';
  return (
    <li
      className={cn(
        'group flex min-w-0 items-center gap-1.5 rounded-md px-1 py-1',
        active ? 'bg-accent' : 'hover:bg-accent/60',
      )}
      title={`${p.address}:${p.port}${p.process ? ` · ${p.process}` : ''}${p.cwd ? ` · ${p.cwd}` : ''}${
        info.localOnly && !https
          ? ' · listens on localhost only: reachable from the workspace (and the AIs), not from your laptop'
          : ''
      }`}
    >
      <button
        type="button"
        onClick={select}
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
      >
        <span className="shrink-0 font-medium text-foreground">{info.name}</span>
        {https && <Lock className="size-3 shrink-0 text-muted-foreground" />}
        <span className="truncate text-muted-foreground">{address}</span>
        {https?.funnel && <PublicBadge />}
      </button>
      {info.web || https ? (
        <a
          href={https ? https.url : `http://${where}`}
          target="_blank"
          rel="noopener noreferrer"
          className={iconBtn}
          title="Open"
          aria-label={`Open ${info.name}`}
        >
          <ExternalLink className="size-3.5" />
        </a>
      ) : (
        <button
          type="button"
          onClick={() =>
            void navigator.clipboard.writeText(where).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
          className={cn(iconBtn, 'w-auto gap-1 px-1.5 font-mono')}
          title={`Copy ${where}`}
          aria-label={`Copy ${info.name} address`}
        >
          {copied ? 'copied' : <Copy className="size-3.5" />}
        </button>
      )}
      <button
        type="button"
        onClick={select}
        disabled={!p.hasLogs}
        className={cn(iconBtn, 'disabled:opacity-30')}
        title={p.hasLogs ? 'Logs' : 'No logs captured'}
        aria-label={`${info.name} logs`}
      >
        <ScrollText className="size-3.5" />
      </button>
    </li>
  );
}

function PublicBadge() {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-0.5 rounded border border-warning/50 px-1 text-[10px] text-warning"
      title="Tailscale Funnel: reachable from the public internet, not just the tailnet"
    >
      <Globe className="size-2.5" />
      public
    </span>
  );
}

/** Something `tailscale serve` exposes that isn't a listed port (files, text, another host). */
function ServedRow({ s }: { s: Served }) {
  const label = s.url.replace(/^https:\/\//, '');
  return (
    <li
      className="flex min-w-0 items-center gap-1.5 px-1 py-1"
      title={`${s.url} → ${s.target} (tailscale serve)`}
    >
      <span className="truncate font-medium text-foreground">{label}</span>
      <span className="truncate text-muted-foreground">→ {s.target}</span>
      {s.funnel && <PublicBadge />}
      {s.kind === 'https' && (
        <a
          href={s.url}
          target="_blank"
          rel="noopener noreferrer"
          className="ml-auto flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label="Open"
        >
          <ExternalLink className="size-3.5" />
        </a>
      )}
    </li>
  );
}

/**
 * A service's recent output, refreshed every few seconds while it's open. Plain text, never HTML.
 * Keyed by port by the parent, so picking another service starts fresh.
 */
export function ServiceLogs({
  tableId,
  service,
}: {
  tableId: string;
  service: SelectedService | null;
}) {
  const [text, setText] = useState<string | null | undefined>(undefined);
  const box = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    if (!service) return;
    let live = true;
    const load = () =>
      void api
        .serviceLogs(tableId, service.port)
        .then((r) => live && setText(r.text))
        .catch(() => live && setText(null));
    load();
    const t = setInterval(load, 3000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [tableId, service]);
  // Follow the end of the log unless the reader scrolled up.
  useLayoutEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  if (!service)
    return (
      <div className="flex h-full items-center justify-center p-4 text-sm text-muted-foreground">
        Pick a service to see its logs.
      </div>
    );
  return (
    <div className="flex h-full flex-col">
      <div className="border-b px-3 py-1.5 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{service.name}</span> · port {service.port} ·
        recent output, refreshes every 3 s
      </div>
      {text === undefined ? (
        <div className="p-3 text-xs text-muted-foreground">Loading…</div>
      ) : text === null || text.trim() === '' ? (
        <div className="p-3 text-xs text-muted-foreground">
          No logs captured for this service. Logs come from its tmux session or the file its output
          goes to; services that log elsewhere (e.g. their own log file) don't show here.
        </div>
      ) : (
        <pre
          ref={box}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
          className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all p-3 font-mono text-xs text-foreground"
        >
          {text}
        </pre>
      )}
    </div>
  );
}
