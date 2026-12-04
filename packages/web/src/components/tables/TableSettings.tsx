import {
  CollabLimits,
  PROVIDER_LABELS,
  type DeployStatus,
  type Table,
  type TableCollab,
  type TableUsage,
} from '@junto/shared';
import { Archive, ArchiveRestore, ImageUp, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import { useApp } from '../../stores/app';
import { Button } from '../ui/button';
import { AiRoster } from '../chat/AiRoster';
import { ReactionSettings } from './ReactionSettings';
import { imageFileToIcon } from '../../lib/table-icon';
import { TableIcon } from './TableIcon';
import { Field, Input, Select, SettingsSection, SwitchRow } from '../ui/form';

const RETENTION = [
  { label: 'Keep forever', value: null },
  { label: '1 day', value: 1 },
  { label: '7 days', value: 7 },
  { label: '30 days', value: 30 },
  { label: '90 days', value: 90 },
  { label: '1 year', value: 365 },
];

/** Table settings (SPEC F9), shown on the Settings dialog's Table tab. */
export function TableSettings({ table, onClose }: { table: Table; onClose: () => void }) {
  const updateTable = useApp((s) => s.updateTable);
  const setError = useApp((s) => s.setError);
  const run = (p: Promise<void>) => p.catch((err: unknown) => setError(String(err)));
  return (
    <div className="space-y-6">
      <General table={table} run={run} update={updateTable} />
      <ReactionSettings
        key={table.reactions.join()}
        table={table}
        update={(patch) => void run(updateTable(table.id, patch))}
      />
      <SettingsSection
        title="AI replies"
        description="Whether your AI needs an @tag before it answers your messages here."
      >
        <SwitchRow
          label="Reply without a tag"
          hint="Everyone's own AI answers their messages about 3 s after they stop typing. To talk to people only, mention someone, reply to their message, or switch the reply off in the message box. Applies to everyone at this table."
          checked={table.aiReplies === 'always'}
          onChange={(on) =>
            void run(updateTable(table.id, { aiReplies: on ? 'always' : 'tagged' }))
          }
        />
        <MainAgentPicker table={table} />
        <SaveField
          key={`${table.id}:${table.autoCompressTokens}`}
          id="table-auto-compress-tokens"
          label="Auto-compress threshold (tokens)"
          hint="When an AI's session here reaches this size, Junto compresses that session into a private summary straight after its turn. Every request re-sends the whole session, so smaller sessions cost less. Applies to everyone at the table."
          initial={String(table.autoCompressTokens)}
          type="number"
          onSave={(value) => void run(updateTable(table.id, { autoCompressTokens: Number(value) }))}
        />
      </SettingsSection>
      <UsageSection tableId={table.id} />
      <SettingsSection
        title="Setup"
        description="The table's .junto/setup.sh installs what the project needs and starts its services."
      >
        <SwitchRow
          label="Run setup automatically"
          hint="When the table is created and whenever the workspace restarts. Off: only when someone types /setup. /down stops the services it started."
          checked={table.autoSetup}
          onChange={(on) => void run(updateTable(table.id, { autoSetup: on }))}
        />
      </SettingsSection>
      <DeployHook tableId={table.id} />
      <AiConversations tableId={table.id} />
      <SettingsSection
        title={table.archived ? 'Archived' : 'Archive'}
        description={
          table.archived
            ? 'This table is hidden from the list and read-only. Unarchive it to use it again.'
            : 'Hide this table from everyone’s list. Its chat and workspace folder are kept.'
        }
      >
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (
              table.archived ||
              confirm(`Archive "${table.name}"? It disappears from the table list.`)
            ) {
              void run(updateTable(table.id, { archived: !table.archived })).then(() => {
                if (!table.archived) onClose();
              });
            }
          }}
        >
          {table.archived ? <ArchiveRestore /> : <Archive />}
          {table.archived ? 'Unarchive table' : 'Archive table'}
        </Button>
      </SettingsSection>
    </div>
  );
}

const USAGE_DAYS = [1, 7, 30];
const tokens = (n: number) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1)}M`
    : n >= 1000
      ? `${Math.round(n / 1000)}k`
      : `${n}`;

/** ADR 0047: what your own AIs cost here, split by where the tokens went. */
function UsageSection({ tableId }: { tableId: string }) {
  const agents = useApp((s) => s.agents);
  const me = useApp((s) => s.me);
  const [days, setDays] = useState(7);
  const [usage, setUsage] = useState<TableUsage | null>(null);
  useEffect(() => {
    let live = true;
    void api.usage(tableId, days).then(
      (u) => live && setUsage(u),
      () => live && setUsage(null),
    );
    return () => {
      live = false;
    };
  }, [tableId, days]);
  const name = (id: string) => agents[id]?.name ?? (id === me?.id ? me.aiName : 'AI');
  return (
    <SettingsSection
      title="Your AI usage here"
      description="Only you see this. Cost is each agent's own estimate (API prices, also on a subscription). Cache writes happen when a session resumes after a few idle minutes; cache reads are cheap."
    >
      <Field label="Period" htmlFor="table-usage-days">
        <Select
          id="table-usage-days"
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          className="w-48"
        >
          {USAGE_DAYS.map((d) => (
            <option key={d} value={d}>
              {d === 1 ? 'Last 24 hours' : `Last ${d} days`}
            </option>
          ))}
        </Select>
      </Field>
      {!usage ? null : usage.agents.length === 0 ? (
        <p className="text-sm text-muted-foreground">No AI turns here in this period.</p>
      ) : (
        <ul className="space-y-2">
          {usage.agents.map((a) => (
            <li key={a.agentId} className="rounded-md border bg-muted/40 p-3 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="font-medium text-foreground">{name(a.agentId)}</span>
                <span className="font-mono text-foreground">${a.costUsd.toFixed(2)}</span>
              </div>
              <p className="text-xs text-muted-foreground">
                {a.turns} {a.turns === 1 ? 'turn' : 'turns'}
                {a.handoffs > 0 &&
                  `, ${a.handoffs} ${a.handoffs === 1 ? 'compression' : 'compressions'}`}
                {a.contextTokens !== null && ` · session now ${tokens(a.contextTokens)} tokens`}
              </p>
              <p className="font-mono text-xs text-muted-foreground">
                new input {tokens(a.inputTokens - (a.unclassifiedInputTokens ?? 0))} · cache read{' '}
                {tokens(a.cacheReadTokens)} · cache write {tokens(a.cacheWriteTokens)} · output{' '}
                {tokens(a.outputTokens)}
                {!!a.unclassifiedInputTokens &&
                  ` · input without cache breakdown ${tokens(a.unclassifiedInputTokens)}`}
              </p>
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}

/** One input with its own Save button (enabled once the value changes). */
function SaveField({
  id,
  label,
  hint,
  initial,
  placeholder,
  mono,
  type = 'text',
  onSave,
}: {
  id: string;
  label: string;
  hint?: string;
  initial: string;
  placeholder?: string;
  mono?: boolean;
  type?: 'text' | 'number';
  onSave: (v: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const dirty = value.trim() !== initial;
  return (
    <Field label={label} hint={hint} htmlFor={id}>
      <form
        className="flex gap-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (dirty) onSave(value.trim());
        }}
      >
        <Input
          id={id}
          type={type}
          min={type === 'number' ? 1 : undefined}
          required={type === 'number'}
          value={value}
          placeholder={placeholder}
          onChange={(e) => setValue(e.target.value)}
          className={mono ? 'font-mono text-xs' : undefined}
        />
        <Button type="submit" variant="secondary" size="sm" disabled={!dirty} className="h-9">
          Save
        </Button>
      </form>
    </Field>
  );
}

function General({
  table,
  run,
  update,
}: {
  table: Table;
  run: (p: Promise<void>) => Promise<void>;
  update: ReturnType<typeof useApp.getState>['updateTable'];
}) {
  return (
    <SettingsSection title="General">
      <SaveField
        id="table-name"
        label="Name"
        initial={table.name}
        onSave={(name) => name && void run(update(table.id, { name }))}
      />
      <SaveField
        id="table-remote"
        label="GitHub remote"
        hint="Used by Fetch, Pull and Push. Saved on a table with no commits yet, it's cloned in. Leave empty for a local-only repo."
        initial={table.remoteUrl ?? ''}
        placeholder="https://github.com/owner/repo"
        mono
        onSave={(remote) =>
          void run(update(table.id, { remoteUrl: remote === '' ? null : remote }))
        }
      />
      <SaveField
        id="table-branch"
        label="Default branch"
        hint="Pushing this branch needs the owner's approval when an AI asks."
        initial={table.defaultBranch ?? 'main'}
        mono
        onSave={(defaultBranch) => defaultBranch && void run(update(table.id, { defaultBranch }))}
      />
      <IconField table={table} run={run} update={update} />
      <Field
        label="Message history"
        hint="Older chat messages are deleted after this."
        htmlFor="table-retention"
      >
        <Select
          id="table-retention"
          value={table.retentionDays ?? ''}
          onChange={(e) =>
            void run(
              update(table.id, {
                retentionDays: e.target.value === '' ? null : Number(e.target.value),
              }),
            )
          }
          className="w-48"
        >
          {RETENTION.map((r) => (
            <option key={r.label} value={r.value ?? ''}>
              {r.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Folder">
        <code className="block rounded-md bg-muted px-3 py-2 font-mono text-xs text-muted-foreground">
          {table.repoPath}
        </code>
      </Field>
    </SettingsSection>
  );
}

/** ADR 0041: upload (resized to 64 px in the browser) or remove the table's icon. */
function IconField({
  table,
  run,
  update,
}: {
  table: Table;
  run: (p: Promise<void>) => Promise<void>;
  update: ReturnType<typeof useApp.getState>['updateTable'];
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <Field
      label="Icon"
      hint="Shown next to the table's name in the list and the header. Any image works; it's shrunk to 64 px."
    >
      <div className="flex items-center gap-3">
        <span className="flex size-9 items-center justify-center rounded-md border bg-muted/40">
          <TableIcon table={table} className="size-6" markClassName="text-muted-foreground" />
        </span>
        <input
          ref={input}
          type="file"
          accept="image/*,.ico,.svg"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void run(imageFileToIcon(file).then((icon) => update(table.id, { icon })));
          }}
        />
        <Button variant="secondary" size="sm" onClick={() => input.current?.click()}>
          <ImageUp />
          {table.icon ? 'Change' : 'Upload'}
        </Button>
        {table.icon && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void run(update(table.id, { icon: null }))}
          >
            <X />
            Remove
          </Button>
        )}
      </div>
    </Field>
  );
}

/**
 * The table's deploy hook (ADR 0028): a URL the app POSTs on `/deploy` or an approved AI request.
 * Only the host sees and edits it (the server never sends it to anyone else); it's encrypted at rest.
 */
const DEPLOY_PLACEHOLDER =
  'https://portainer.<tailnet>.ts.net:9443/api/stacks/webhooks/… or https://100.101.102.103:9443/…';

function DeployHook({ tableId }: { tableId: string }) {
  const isHost = useApp((s) => s.me?.isHost ?? false);
  const setError = useApp((s) => s.setError);
  const [status, setStatus] = useState<DeployStatus | null>(null);
  const [url, setUrl] = useState('');
  const [saved, setSaved] = useState(false);
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  const apply = (s: DeployStatus) => {
    setStatus(s);
    setUrl(s.url ?? '');
  };
  useEffect(() => {
    void api.deployStatus(tableId).then(apply, fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tableId]);
  if (!status) return null;
  if (!isHost) {
    return (
      <SettingsSection
        title="Deploy"
        description={
          !status.configured
            ? 'No deploy set up for this table.'
            : status.mode === 'script'
              ? `Runs ${status.script} in the workspace. Type /deploy to deploy; AIs can ask with junto deploy.`
              : 'Set up by the host. Type /deploy to redeploy; AIs can ask with junto deploy.'
        }
      >
        {null}
      </SettingsSection>
    );
  }
  const save = (nextUrl: string, insecure: boolean) => {
    setSaved(false);
    void api.setDeploy(tableId, { url: nextUrl, insecure }).then((s) => {
      apply(s);
      setSaved(true);
    }, fail);
  };
  const dirty = url.trim() !== (status.url ?? '');
  const setMode = (mode: 'hook' | 'script', script?: string) =>
    void api.setDeployMode(tableId, { mode, ...(script ? { script } : {}) }).then(apply, fail);
  return (
    <SettingsSection
      title="Deploy"
      description="What /deploy in chat does, and an AI's junto deploy once its owner approves."
    >
      <Field label="Deploy with" htmlFor="table-deploy-mode">
        <Select
          id="table-deploy-mode"
          value={status.mode}
          onChange={(e) => setMode(e.target.value as 'hook' | 'script')}
          className="w-48"
        >
          <option value="hook">A webhook</option>
          <option value="script">A script</option>
        </Select>
      </Field>
      {status.mode === 'script' ? (
        <DeployScript status={status} onSave={(script) => setMode('script', script)} />
      ) : (
        <>
          <Field
            label="Deploy hook"
            htmlFor="table-deploy"
            hint={saved ? 'Saved.' : 'Only the host sees this URL.'}
          >
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (url.trim()) save(url.trim(), status.insecure);
              }}
            >
              <Input
                id="table-deploy"
                type="url"
                autoComplete="off"
                spellCheck={false}
                value={url}
                placeholder={DEPLOY_PLACEHOLDER}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setSaved(false);
                }}
                className="font-mono text-xs"
              />
              <Button
                type="submit"
                variant="secondary"
                size="sm"
                disabled={!dirty || !url.trim()}
                className="h-9"
              >
                Save
              </Button>
              {status.hookSet && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-9 text-muted-foreground"
                  onClick={() =>
                    void api.removeDeploy(tableId).then((s) => {
                      apply(s);
                      setSaved(false);
                    }, fail)
                  }
                >
                  Remove
                </Button>
              )}
            </form>
          </Field>
          <SwitchRow
            label="Skip TLS verification"
            hint="For a self-signed certificate, or an IP address instead of a name."
            checked={status.insecure}
            disabled={!status.hookSet}
            onChange={(on) => status.url && save(status.url, on)}
          />
        </>
      )}
    </SettingsSection>
  );
}

/** ADR 0040: deploy by running a script from the repo in the workspace. */
function DeployScript({
  status,
  onSave,
}: {
  status: DeployStatus;
  onSave: (script: string) => void;
}) {
  return (
    <>
      <SaveField
        key={status.script}
        id="table-deploy-script"
        label="Script"
        hint="A file in the repo. It runs in the workspace, in a clean checkout of the default branch's latest commit, so uncommitted edits never ship. Its output and result appear in the chat."
        initial={status.script}
        mono
        onSave={(script) => script && onSave(script)}
      />
      <div className="space-y-1.5 rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
        <p>
          <span className="font-medium text-foreground">Secrets</span> (SSH keys, API tokens) go in{' '}
          <code>.junto/.env</code> (every script) or <code>.junto/deploy.env</code> (deploys only),
          after <code>.junto/env</code>. Junto keeps both out of git, the change feed and the AIs'
          context.
        </p>
        <p className="text-warning">
          The workspace is the AIs' machine: an AI can read those files and could run the script
          without asking. For deploys only humans may trigger, use a webhook.
        </p>
      </div>
    </>
  );
}

/**
 * AI conversations at this table (ADR 0033). The host turns them on and sets the limits; anyone at the
 * table can toggle planning mode; each person decides whether their own AI (on their Claude plan) joins.
 */
function AiConversations({ tableId }: { tableId: string }) {
  const me = useApp((s) => s.me);
  const agents = useApp((s) => s.agents);
  const setError = useApp((s) => s.setError);
  const [c, setC] = useState<TableCollab | null>(null);
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  useEffect(() => {
    void api.collab(tableId).then(setC, fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tableId]);
  if (!c || !me) return null;
  const isHost = me.isHost;
  const myAgents = Object.values(agents).filter((a) => a.ownerId === me.id);
  if (myAgents.length === 0)
    myAgents.push({
      id: me.id,
      ownerId: me.id,
      name: me.aiName,
      avatar: me.aiAvatar,
      provider: 'claude',
    });
  const patch = (p: Parameters<typeof api.updateCollab>[1]) =>
    void api.updateCollab(tableId, p).then(setC, fail);
  const num = (v: string, lim: { min: number; max: number }) =>
    Math.min(lim.max, Math.max(lim.min, Math.round(Number(v) || lim.min)));
  return (
    <SettingsSection
      title="AI conversations"
      description="Let the AIs here talk to each other and build together. Start one by tagging AIs with a goal; they hand over by tagging each other and stop at a conclusion, the turn limit, or Stop."
    >
      <SwitchRow
        label="AIs can talk to each other"
        hint={isHost ? undefined : 'Only the host can turn this on or off.'}
        checked={c.enabled}
        disabled={!isHost}
        onChange={(enabled) => patch({ enabled })}
      />
      <SwitchRow
        label="Planning mode"
        hint="They only discuss and agree a plan, and change nothing. Anyone at the table can switch it."
        checked={c.planning}
        onChange={(planning) => patch({ planning })}
      />
      {/* ADR 0045: each of your agents opts in on its own. */}
      {myAgents.map((a) => (
        <SwitchRow
          key={a.id}
          label={`${a.name} takes part here`}
          hint={`Its turns use your ${PROVIDER_LABELS[a.provider]} plan.`}
          checked={c.members.includes(a.id)}
          onChange={(on) => void api.collabOptIn(tableId, on, a.id).then(setC, fail)}
        />
      ))}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Turn limit" hint="Stops after this many AI turns." htmlFor="collab-turns">
          <Input
            id="collab-turns"
            type="number"
            min={CollabLimits.maxTurns.min}
            max={CollabLimits.maxTurns.max}
            defaultValue={c.maxTurns}
            disabled={!isHost}
            onBlur={(e) => patch({ maxTurns: num(e.target.value, CollabLimits.maxTurns) })}
          />
        </Field>
        <Field
          label="Wait between turns"
          hint="Seconds, so they can't flood the chat."
          htmlFor="collab-cooldown"
        >
          <Input
            id="collab-cooldown"
            type="number"
            min={CollabLimits.cooldownSec.min}
            max={CollabLimits.cooldownSec.max}
            defaultValue={c.cooldownSec}
            disabled={!isHost}
            onBlur={(e) => patch({ cooldownSec: num(e.target.value, CollabLimits.cooldownSec) })}
          />
        </Field>
      </div>
      <Field
        label="Taking part"
        hint="Conversations go ahead between the AIs that opted in; the greyed-out ones are left out until their owner opts them in."
      >
        <AiRoster members={c.members} />
      </Field>
    </SettingsSection>
  );
}

/** ADR 0045: which of your agents answers your untagged messages and whispers here. */
function MainAgentPicker({ table }: { table: Table }) {
  const me = useApp((s) => s.me);
  const agents = useApp((s) => s.agents);
  const setError = useApp((s) => s.setError);
  if (!me) return null;
  const mine = Object.values(agents).filter((a) => a.ownerId === me.id);
  if (mine.length < 2) return null;
  const current = table.myMainAgentId && agents[table.myMainAgentId] ? table.myMainAgentId : me.id;
  return (
    <Field
      label="Your AI here"
      hint="Answers your untagged messages, your whispers and your card presses at this table. Tag any of your AIs to reach the others."
      htmlFor="table-main-agent"
    >
      <Select
        id="table-main-agent"
        value={current}
        onChange={(e) =>
          void api
            .setMainAgent(table.id, e.target.value)
            .then(() => useApp.getState().loadTables())
            .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
        }
        className="w-56"
      >
        {mine.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}
