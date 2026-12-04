import {
  AGENT_MODELS,
  AI_AVATARS,
  agentEfforts,
  AgentProvider,
  type AgentAuth,
  type AgentEffort,
  KEY_ONLY_PROVIDERS,
  MODEL_REQUIRED_PROVIDERS,
  type OpenRouterKind,
  type OpenRouterModel,
  PROVIDER_KEY,
  AVAILABLE_PROVIDERS,
  BETA_PROVIDERS,
  MAX_AGENTS,
  PROVIDER_LABELS,
  type AiAvatar,
  type MyAgent,
  type ProviderStatus,
  type NotifyPrefs,
  capitalizeAiName,
  AI_CHARACTER_MAX,
} from '@junto/shared';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api } from '../../api/client';
import { AI_AVATAR_STYLE } from '../../lib/ai-avatars';
import { useTheme, type ThemePref } from '../../lib/theme';
import { Monitor, Moon, Sun, X } from 'lucide-react';
import { setSoundEnabled, soundEnabled } from '../../lib/sound';
import { useApp, type SettingsTab } from '../../stores/app';
import {
  Field as FormField,
  Input,
  Select,
  SettingsSection,
  SwitchRow,
  Textarea,
} from '../ui/form';
import { TableSettings } from '../tables/TableSettings';
import { Avatar } from '../Avatar';
import { Button } from '../ui/button';

type Tab = SettingsTab;
const fail = (e: unknown) => useApp.getState().setError(e instanceof Error ? e.message : String(e));

const PREF_LABELS: Record<keyof NotifyPrefs, string> = {
  mentions: 'Someone mentions you or your AI',
  aiTagAttempts: 'Someone tries to tag your AI',
  runs: 'Your AI finishes or fails a run',
  setupFailures: 'A setup you started fails',
};

/** Settings (SPEC F9): Profile, Table, and Server (host only). */
export function SettingsDialog({
  onClose,
  initialTab = 'profile',
}: {
  onClose: () => void;
  initialTab?: Tab;
}) {
  const me = useApp((s) => s.me);
  const table = useApp((s) => s.tables.find((r) => r.id === s.currentTableId));
  const [tab, setTab] = useState<Tab>(initialTab);
  if (!me) return null;
  const tabs: Tab[] = me.isHost
    ? ['profile', 'appearance', 'table', 'server']
    : ['profile', 'appearance', 'table'];
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-[40rem] max-w-full flex-col rounded-xl border bg-popover text-popover-foreground shadow-lg"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Settings"
      >
        <div className="flex items-center gap-2 border-b px-4 py-3 text-sm">
          <div className="inline-flex h-9 items-center rounded-lg bg-muted p-1">
            {tabs.map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`h-7 rounded-md px-3 capitalize transition-colors ${tab === t ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'}`}
              >
                {t}
              </button>
            ))}
          </div>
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
        <div className="min-h-0 flex-1 overflow-y-auto p-5 text-sm">
          {tab === 'profile' && <ProfileTab />}
          {tab === 'appearance' && <AppearanceTab />}
          {tab === 'table' &&
            (table ? (
              <TableSettings table={table} onClose={onClose} />
            ) : (
              <div className="text-muted-foreground">Open a table first.</div>
            ))}
          {tab === 'server' && <ServerTab />}
        </div>
      </div>
    </div>
  );
}

function Field({
  id,
  label,
  value,
  onChange,
  type = 'text',
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
}) {
  return (
    <FormField label={label} htmlFor={id}>
      <Input id={id} type={type} value={value} onChange={(e) => onChange(e.target.value)} />
    </FormField>
  );
}

function AiAvatarPicker({
  value,
  onChange,
}: {
  value: AiAvatar | null;
  onChange: (v: AiAvatar) => void;
}) {
  const current = value ?? 'spark';
  return (
    <div className="space-y-1.5">
      <span className="block text-sm font-medium leading-none">AI avatar</span>
      <div role="radiogroup" aria-label="AI avatar" className="flex flex-wrap gap-1.5">
        {AI_AVATARS.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={current === id}
            aria-label={AI_AVATAR_STYLE[id].label}
            title={AI_AVATAR_STYLE[id].label}
            onClick={() => onChange(id)}
            className={`rounded-full p-0.5 ring-2 ${current === id ? 'ring-ring' : 'ring-transparent hover:ring-input'}`}
          >
            <Avatar name={AI_AVATAR_STYLE[id].label} ai aiAvatar={id} size={30} />
          </button>
        ))}
      </div>
    </div>
  );
}

function ProfileTab() {
  const me = useApp((s) => s.me)!;
  const [displayName, setDisplayName] = useState(me.displayName);
  const [gitName, setGitName] = useState(me.gitName ?? '');
  const [gitEmail, setGitEmail] = useState(me.gitEmail ?? '');
  const [prefs, setPrefs] = useState<NotifyPrefs>(me.notifyPrefs);
  const [perm, setPerm] = useState(
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
  );
  const [saved, setSaved] = useState(false);
  const [sound, setSound] = useState(soundEnabled);

  const save = (e: FormEvent) => {
    e.preventDefault();
    api
      .updateMe({
        displayName,
        ...(gitName ? { gitName } : {}),
        ...(gitEmail ? { gitEmail } : {}),
        notifyPrefs: prefs,
      })
      .then((m) => {
        useApp.setState({ me: m });
        void useApp.getState().refreshUsers();
        setSaved(true);
      })
      .catch(fail);
  };
  return (
    <div className="space-y-6">
      <SettingsSection title="Profile">
        <FormField label="Display name" htmlFor="s-name">
          <Input
            id="s-name"
            form="profile-settings"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </FormField>
      </SettingsSection>
      <YourAis />
      <form id="profile-settings" onSubmit={save} className="space-y-6 border-t pt-4">
        <SettingsSection
          title="Git author"
          description="Used for commits you make from the git panel."
        >
          <div className="grid grid-cols-2 gap-3">
            <Field id="s-gitname" label="Name" value={gitName} onChange={setGitName} />
            <Field
              id="s-gitemail"
              label="Email"
              value={gitEmail}
              onChange={setGitEmail}
              type="email"
            />
          </div>
        </SettingsSection>
        <SettingsSection title="Notifications" description="Only while Junto is in the background.">
          {(Object.keys(PREF_LABELS) as (keyof NotifyPrefs)[]).map((k) => (
            <SwitchRow
              key={k}
              label={PREF_LABELS[k]}
              checked={prefs[k]}
              onChange={(on) => setPrefs({ ...prefs, [k]: on })}
            />
          ))}
          <SwitchRow
            label="Play a soft sound for new messages"
            hint="This browser only; takes effect straight away."
            checked={sound}
            onChange={(on) => {
              setSound(on);
              setSoundEnabled(on);
            }}
          />
          {perm !== 'granted' && perm !== 'unsupported' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={perm === 'denied'}
              onClick={() => void Notification.requestPermission().then(setPerm)}
            >
              {perm === 'denied'
                ? 'Notifications are blocked in this browser'
                : 'Enable notifications'}
            </Button>
          )}
        </SettingsSection>
        <div className="flex items-center gap-3 border-t pt-4">
          <Button type="submit" size="sm">
            Save profile
          </Button>
          {saved && <span className="text-xs text-success">Saved.</span>}
        </div>
      </form>
    </div>
  );
}

function ServerTab() {
  const [days, setDays] = useState<number | null>(null);
  const [room, setRoom] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    void api.serverSettings().then((s) => {
      setDays(s.snapshotRetentionDays);
      setRoom(s.roomName);
    }, fail);
  }, []);
  if (days === null) return <div className="text-muted-foreground">Loading…</div>;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void api
          .updateServerSettings({
            snapshotRetentionDays: days,
            ...(room.trim() ? { roomName: room.trim() } : {}),
          })
          .then((s) => {
            useApp.setState({ roomName: s.roomName });
            setSaved(true);
          }, fail);
      }}
      className="space-y-6"
    >
      <SettingsSection
        title="Room"
        description="The Room is this whole room server: everyone, their AIs and the shared workspace. Tables are the conversations inside it, each with its own repo."
      >
        <FormField label="Room name" htmlFor="s-room">
          <Input
            id="s-room"
            value={room}
            maxLength={60}
            onChange={(e) => setRoom(e.target.value)}
          />
        </FormField>
      </SettingsSection>
      <SettingsSection
        title="Workspace"
        description="Resource limits are shown in the Setup checklist (they come from Docker on the host; change them with JUNTO_WS_MEM / JUNTO_WS_CPUS and junto up → update)."
      >
        <FormField label="Keep workspace snapshots for" hint="Days (1–365)." htmlFor="s-ret">
          <Input
            id="s-ret"
            type="number"
            min={1}
            max={365}
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="w-28"
          />
        </FormField>
      </SettingsSection>
      <div className="flex items-center gap-3 border-t pt-4">
        <Button type="submit" size="sm">
          Save
        </Button>
        {saved && <span className="text-xs text-success">Saved.</span>}
      </div>
    </form>
  );
}

const THEMES: { id: ThemePref; label: string; icon: typeof Sun }[] = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'system', label: 'System', icon: Monitor },
];

/** Light, dark or follow the system. Saved in this browser only. */
function AppearanceTab() {
  const pref = useTheme((s) => s.pref);
  const setPref = useTheme((s) => s.setPref);
  return (
    <SettingsSection title="Theme" description="Saved in this browser.">
      <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-2">
        {THEMES.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={pref === id}
            onClick={() => setPref(id)}
            className={`flex flex-col items-center gap-2 rounded-lg border p-3 text-sm transition-colors ${
              pref === id
                ? 'border-brand bg-brand/5 font-medium ring-2 ring-brand/20'
                : 'hover:bg-accent'
            }`}
          >
            <Icon className="size-5" />
            {label}
          </button>
        ))}
      </div>
    </SettingsSection>
  );
}

/** ADR 0050: OpenRouter's live list, loaded once per page (the app caches it for an hour). */
let openRouterList: Promise<OpenRouterModel[]> | null = null;
function useOpenRouterModels(on: boolean): OpenRouterModel[] {
  const [models, setModels] = useState<OpenRouterModel[]>([]);
  useEffect(() => {
    if (!on) return;
    openRouterList ??= api.openRouterModels().then(
      (r) => r.models,
      () => {
        openRouterList = null;
        return [];
      },
    );
    let live = true;
    void openRouterList.then((m) => live && setModels(m));
    return () => {
      live = false;
    };
  }, [on]);
  return models;
}

const KIND_GROUPS: { kind: OpenRouterKind; label: string }[] = [
  { kind: 'agent', label: 'Works in the workspace' },
  { kind: 'image', label: 'Makes images' },
  { kind: 'video', label: 'Makes video' },
  { kind: 'audio', label: 'Makes audio' },
  { kind: 'text', label: 'Chat only (no tools)' },
];
const GENERATES: Partial<Record<OpenRouterKind, string>> = {
  image: 'an image',
  video: 'a video',
  audio: 'audio',
  text: 'a written answer',
};

/** ADR 0045: all of your coding agents, starting with your default AI. */
function YourAis() {
  const me = useApp((s) => s.me)!;
  const [agents, setAgents] = useState<MyAgent[] | null>(null);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [name, setName] = useState('');
  const [provider, setProvider] = useState<AgentProvider>('claude');
  const load = useCallback(
    () =>
      api.myAgents().then((r) => {
        setAgents(r.agents);
        setProviders(r.providers ?? []);
      }, fail),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  if (!agents) return null;
  const add = () => {
    if (!name.trim()) return;
    void api
      .createAgent({ name: name.trim(), provider })
      .then(() => {
        setName('');
        return load();
      })
      .catch(fail);
  };
  const providerOptions = AgentProvider.options.map((p) => (
    <option key={p} value={p} disabled={!AVAILABLE_PROVIDERS.includes(p)}>
      {PROVIDER_LABELS[p]}
      {!AVAILABLE_PROVIDERS.includes(p)
        ? ' (coming soon)'
        : BETA_PROVIDERS.includes(p)
          ? ' (beta)'
          : ''}
    </option>
  ));
  return (
    <SettingsSection
      title="Your AIs"
      description={`You can have up to ${MAX_AGENTS} AIs. Choose which AI answers untagged messages in each table’s settings.`}
    >
      {agents.map((a) => (
        <AgentRow
          key={a.id}
          agent={a}
          primary={a.id === me.id}
          options={providerOptions}
          status={providers.find((p) => p.id === a.provider)}
          helperSeen={providers.length > 0}
          onChanged={(updated) => {
            if (!updated) {
              void load();
              return;
            }
            setAgents(
              (current) =>
                current?.map((item) => (item.id === updated.id ? updated : item)) ?? null,
            );
            if (updated.id === me.id) {
              useApp.setState((state) => ({
                me: state.me && {
                  ...state.me,
                  aiName: updated.name,
                  aiAvatar: updated.avatar,
                  aiCharacter: updated.character,
                },
              }));
              void useApp.getState().refreshUsers().catch(fail);
            }
          }}
        />
      ))}
      {agents.length < MAX_AGENTS && (
        <div className="flex flex-wrap items-end gap-2">
          <FormField label="New AI" htmlFor="new-ai-name">
            <Input
              id="new-ai-name"
              value={name}
              placeholder="e.g. Reviewer"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  add();
                }
              }}
              className="w-48"
            />
          </FormField>
          <select
            aria-label="Coding agent"
            value={provider}
            onChange={(e) => setProvider(e.target.value as AgentProvider)}
            className="h-9 rounded-md border border-input bg-transparent px-2 text-sm"
          >
            {providerOptions}
          </select>
          <Button type="button" variant="secondary" size="sm" className="h-9" onClick={add}>
            Add AI
          </Button>
        </div>
      )}
    </SettingsSection>
  );
}

function AgentRow({
  agent,
  primary,
  options,
  status,
  helperSeen,
  onChanged,
}: {
  agent: MyAgent;
  primary: boolean;
  options: ReactNode;
  /** What your helper reported for this AI's coding agent (ADR 0045). */
  status: ProviderStatus | undefined;
  helperSeen: boolean;
  onChanged: (agent?: MyAgent) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [name, setName] = useState(agent.name);
  const [avatar, setAvatar] = useState<AiAvatar | null>(agent.avatar);
  const [provider, setProvider] = useState<AgentProvider>(agent.provider);
  const [model, setModel] = useState(agent.model ?? '');
  const [effort, setEffort] = useState<AgentEffort | null>(agent.effort);
  const [auth, setAuth] = useState<AgentAuth | null>(agent.auth);
  // OpenRouter's and Ollama's models come from live lists, which always include the current choice.
  const live = (p: AgentProvider) => p === 'openrouter' || p === 'ollama';
  const [customModel, setCustomModel] = useState(
    !!agent.model &&
      !live(agent.provider) &&
      !AGENT_MODELS[agent.provider].some((item) => item.id === agent.model),
  );
  const openRouter = useOpenRouterModels(provider === 'openrouter');
  const liveModels: { id: string; label: string; kind?: OpenRouterKind }[] =
    provider === 'openrouter'
      ? openRouter.map((m) => ({ id: m.id, label: m.name, kind: m.kind }))
      : provider === 'ollama'
        ? (status?.models ?? []).map((id) => ({ id, label: id }))
        : [];
  const keyOnly = KEY_ONLY_PROVIDERS.includes(provider);
  const needsKey = PROVIDER_KEY[provider] !== 'none';
  const modelRequired = MODEL_REQUIRED_PROVIDERS.includes(provider);
  const [character, setCharacter] = useState(agent.character);
  const [open, setOpen] = useState(false);
  const modelId = model.trim() || null;
  const efforts = agentEfforts(provider, modelId);
  const dirty =
    name !== agent.name ||
    avatar !== agent.avatar ||
    provider !== agent.provider ||
    modelId !== agent.model ||
    effort !== agent.effort ||
    auth !== agent.auth ||
    character !== agent.character;
  const kind = openRouter.find((m) => m.id === model)?.kind;
  const keyName = PROVIDER_KEY[provider];
  const changeModel = (value: string) => {
    setModel(value);
    setEffort(null);
    setSaved(false);
  };
  const save = () => {
    setSaving(true);
    setSaved(false);
    void api
      .updateAgent(agent.id, {
        name: name.trim(),
        avatar,
        provider,
        model: modelId,
        effort,
        auth,
        character,
      })
      .then((updated) => {
        setName(updated.name);
        setCharacter(updated.character);
        setAuth(updated.auth);
        onChanged(updated);
        setSaved(true);
      }, fail)
      .finally(() => setSaving(false));
  };
  return (
    <fieldset
      aria-label={primary ? 'Default AI' : agent.name}
      disabled={saving}
      className="min-w-0 space-y-3 rounded-lg border p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Avatar name={name} ai aiAvatar={avatar} size={24} />
        <Input
          aria-label="AI name"
          value={name}
          onChange={(e) => setName(capitalizeAiName(e.target.value))}
          className="w-44"
        />
        {primary && <span className="text-xs text-muted-foreground">Default AI</span>}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <FormField label="Coding agent" htmlFor={`provider-${agent.id}`}>
          <Select
            id={`provider-${agent.id}`}
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value as AgentProvider);
              setCustomModel(false);
              changeModel('');
            }}
          >
            {options}
          </Select>
        </FormField>
        <FormField label="Model" htmlFor={`model-${agent.id}`}>
          <Select
            id={`model-${agent.id}`}
            value={customModel ? '__custom' : model}
            onChange={(e) => {
              const custom = e.target.value === '__custom';
              setCustomModel(custom);
              changeModel(custom ? '' : e.target.value);
            }}
          >
            <option value="">{modelRequired ? 'Choose a model…' : 'Laptop default'}</option>
            {AGENT_MODELS[provider].map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
            {live(provider) && model && !customModel && !liveModels.some((m) => m.id === model) && (
              <option value={model}>{model}</option>
            )}
            {provider === 'openrouter'
              ? KIND_GROUPS.map(({ kind: k, label }) => {
                  const items = liveModels.filter((m) => m.kind === k);
                  return items.length === 0 ? null : (
                    <optgroup key={k} label={`${label} (${items.length})`}>
                      {items.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </optgroup>
                  );
                })
              : liveModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
            <option value="__custom">Custom model…</option>
          </Select>
        </FormField>
        <FormField label="Effort" htmlFor={`effort-${agent.id}`}>
          <Select
            id={`effort-${agent.id}`}
            disabled={efforts.length === 0}
            value={effort ?? ''}
            onChange={(e) => {
              setEffort(e.target.value ? (e.target.value as AgentEffort) : null);
              setSaved(false);
            }}
          >
            <option value="">Model default</option>
            {efforts.map((level) => (
              <option key={level} value={level}>
                {level.charAt(0).toUpperCase() + level.slice(1)}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Sign-in" htmlFor={`auth-${agent.id}`}>
          <Select
            id={`auth-${agent.id}`}
            disabled={keyOnly || !needsKey}
            value={keyOnly ? 'apiKey' : !needsKey ? '' : (auth ?? '')}
            onChange={(e) => {
              setAuth(e.target.value ? (e.target.value as AgentAuth) : null);
              setSaved(false);
            }}
          >
            <option value="">{needsKey ? 'Laptop default' : 'None needed (runs locally)'}</option>
            <option value="subscription">Subscription sign-in</option>
            <option value="apiKey">API key (from your laptop)</option>
          </Select>
        </FormField>
      </div>
      {(keyOnly || auth === 'apiKey') && status?.keySet === false && (
        <p className="text-xs text-warning">
          No key saved on your laptop yet: run{' '}
          <code>junto key set {typeof keyName === 'string' ? keyName : '<provider>'}</code>. It
          stays on your laptop.
        </p>
      )}
      {provider === 'openrouter' && kind && GENERATES[kind] && (
        <p className="text-xs text-muted-foreground">
          A generator AI: tag it with a prompt and it posts {GENERATES[kind]} and saves files to{' '}
          <code>generated/</code>. It can’t run commands in the workspace.
        </p>
      )}
      {customModel && (
        <FormField label="Custom model ID" htmlFor={`custom-model-${agent.id}`}>
          <Input
            id={`custom-model-${agent.id}`}
            value={model}
            maxLength={160}
            placeholder={
              provider === 'opencode' || provider === 'openrouter'
                ? 'provider/model'
                : 'Model ID from your coding CLI'
            }
            onChange={(e) => changeModel(e.target.value)}
          />
        </FormField>
      )}
      {helperSeen && !status?.ok && (
        <p className="text-xs text-warning">
          {status?.problem ??
            `Your helper can't run ${PROVIDER_LABELS[agent.provider]} yet, so ${agent.name} won't answer.`}
        </p>
      )}
      {open && (
        <>
          <AiAvatarPicker value={avatar} onChange={setAvatar} />
          <Textarea
            aria-label={`${agent.name}'s character`}
            value={character}
            maxLength={AI_CHARACTER_MAX}
            rows={3}
            placeholder="How it should come across: tone, humour, how much risk to take."
            onChange={(e) => setCharacter(e.target.value)}
          />
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide avatar and character' : 'Avatar and character'}
        </Button>
        <div className="ml-auto flex items-center gap-2">
          {saved && !dirty && (
            <span role="status" className="text-xs text-success">
              Saved.
            </span>
          )}
          {!primary && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              onClick={() => {
                if (confirm(`Remove ${agent.name}? Its past messages stay.`))
                  void api.deleteAgent(agent.id).then(() => onChanged(), fail);
              }}
            >
              Remove
            </Button>
          )}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!dirty || !name.trim() || ((customModel || modelRequired) && !modelId)}
            onClick={save}
          >
            Save AI
          </Button>
        </div>
      </div>
    </fieldset>
  );
}
