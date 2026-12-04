import { LIMITS, parseMentions, renderMentions, utf8Bytes, type Attachment } from '@junto/shared';
import {
  ArrowUp,
  AtSign,
  Bot,
  FileText,
  LoaderCircle,
  Paperclip,
  Reply as ReplyIcon,
  X,
} from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import {
  applyPicks,
  findMentionQuery,
  insertMention,
  mentionCandidates,
  whisperMentionCandidates,
  type MentionPick,
} from '../../lib/mention-input';
import { api } from '../../api/client';
import { cn } from '../../lib/cn';
import { myMainAgent, useApp } from '../../stores/app';
import { useDrafts } from '../../stores/drafts';

const WHISPER_COMMAND = /^\/(?:whisper|w)(?:\s+([\s\S]*))?$/;

const TYPING_EVERY_MS = 3_000;
/** ADR 0039: where your AI replies without a tag, it waits ~3 s after you stop typing, so ping more often. */
const TYPING_EVERY_MS_AUTO = 1_000;

/** Slash commands, handled by the client (PLAN step 3.8). `args`: the command takes text after it. */
const SLASH_COMMANDS = [
  { cmd: '/new', hint: 'Start a new AI session with no earlier context', args: false },
  { cmd: '/compress', hint: 'Compress all your AI sessions at this table', args: false },
  { cmd: '/sessions', hint: "Your AI's sessions here: resume an older one", args: false },
  { cmd: '/whisper', hint: 'Say something privately to your AI', args: true },
  { cmd: '/w', hint: 'Short for /whisper', args: true },
  { cmd: '/setup', hint: "Run this table's setup script", args: false },
  { cmd: '/down', hint: "Stop the services this table's setup started", args: false },
  { cmd: '/deploy', hint: "Redeploy this table's app (if it has a deploy hook)", args: false },
] as const;

/** A file being attached (ADR 0031): uploads as soon as it's added; sent by id with the message. */
type PendingFile = {
  key: string;
  name: string;
  size: number;
  /** Local preview for images (an object URL), revoked when removed or sent. */
  preview?: string;
  status: 'uploading' | 'ready';
  attachment?: Attachment;
};

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Pause in typing before the draft is saved (see below). */
const DRAFT_SAVE_MS = 400;

export function Composer({ tableId, disabled }: { tableId: string; disabled: boolean }) {
  const users = useApp((s) => s.users);
  const agents = useApp((s) => s.agents);
  const me = useApp((s) => s.me);
  // ADR 0045: your agent that answers untagged messages here.
  const mainAgentName = useApp((s) => myMainAgent(s, tableId)?.name);
  const replyTo = useApp((s) => s.replyTo);
  const setReplyTo = useApp((s) => s.setReplyTo);
  const sendMessage = useApp((s) => s.sendMessage);
  const sendTyping = useApp((s) => s.sendTyping);
  const setError = useApp((s) => s.setError);
  // A prepared text (e.g. "Post as me") wins over the table's saved draft.
  const draft = useApp((s) => (s.draft?.tableId === tableId ? s.draft : null));
  const saved = draft ? undefined : useDrafts.getState().drafts[tableId];
  const [text, setText] = useState(draft?.text ?? saved?.text ?? '');
  const [picks, setPicks] = useState<MentionPick[]>(draft?.picks ?? saved?.picks ?? []);
  // Keep the unsent text when switching tables (the sidebar shows a pen for it). Saved after a pause in
  // typing, not on every key (each save redraws the sidebar and writes localStorage), and when leaving.
  const latestDraft = useRef({ tableId, text, picks });
  useEffect(() => {
    latestDraft.current = { tableId, text, picks };
    const t = setTimeout(() => useDrafts.getState().save(tableId, { text, picks }), DRAFT_SAVE_MS);
    return () => clearTimeout(t);
  }, [tableId, text, picks]);
  useEffect(
    () => () => {
      const d = latestDraft.current;
      useDrafts.getState().save(d.tableId, { text: d.text, picks: d.picks });
    },
    [],
  );
  const [query, setQuery] = useState<{ query: string; start: number } | null>(null);
  const [active, setActive] = useState(0);
  const [sending, setSending] = useState(false);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [dragging, setDragging] = useState(false);
  /** ADR 0039: "don't reply to this one", for the next message only. */
  const [noAi, setNoAi] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const filesRef = useRef(files);
  const nextKey = useRef(0);
  useEffect(() => {
    filesRef.current = files;
  }, [files]);
  // Free image previews when leaving the table.
  useEffect(
    () => () => filesRef.current.forEach((f) => f.preview && URL.revokeObjectURL(f.preview)),
    [],
  );

  const addFiles = (list: File[]) => {
    for (const file of list) {
      if (file.size > LIMITS.uploadBytes) {
        setError(`${file.name || 'That file'} is larger than 20 MB.`);
        continue;
      }
      if (filesRef.current.length >= LIMITS.attachmentsPerMessage) {
        setError(`Up to ${LIMITS.attachmentsPerMessage} files per message.`);
        break;
      }
      const key = `f${++nextKey.current}`;
      const preview = file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined;
      const item: PendingFile = {
        key,
        name: file.name || 'pasted-image.png',
        size: file.size,
        preview,
        status: 'uploading',
      };
      filesRef.current = [...filesRef.current, item];
      setFiles(filesRef.current);
      api
        .upload(tableId, file)
        .then((attachment) =>
          setFiles((fs) =>
            fs.map((f) => (f.key === key ? { ...f, status: 'ready', attachment } : f)),
          ),
        )
        .catch((err: unknown) => {
          setError(err instanceof Error ? err.message : String(err));
          removeFile(key);
        });
    }
  };
  const removeFile = (key: string) =>
    setFiles((fs) => {
      const f = fs.find((x) => x.key === key);
      if (f?.preview) URL.revokeObjectURL(f.preview);
      return fs.filter((x) => x.key !== key);
    });
  const onDrop = (e: DragEvent) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    setDragging(false);
    if (!disabled) addFiles([...e.dataTransfer.files]);
  };
  const area = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);
  const pendingCaret = useRef<number | null>(null);

  // Place the caret in the same commit as the inserted mention, before any further typing.
  useLayoutEffect(() => {
    const el = area.current;
    if (el && pendingCaret.current !== null) {
      el.focus();
      el.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  }, [text]);

  const whisper = WHISPER_COMMAND.exec(text.trim());
  const isWhisper = whisper !== null;
  const candidates = useMemo(() => {
    if (!query) return [];
    return isWhisper
      ? whisperMentionCandidates(me?.id, query.query, Object.values(agents))
      : mentionCandidates(Object.values(users), query.query, Object.values(agents));
  }, [query, users, agents, me?.id, isWhisper]);
  const tooLong = utf8Bytes(text) > LIMITS.messageBodyBytes;
  // Slash-command suggestions while the box holds just "/word"; hidden once a command that takes no
  // text is typed in full (so Enter sends it), or after Escape until the text changes.
  const [slashActive, setSlashActive] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null);
  const slash = useMemo(() => {
    const m = /^\/(\S*)$/.exec(text);
    if (!m || slashDismissed === text) return [];
    const typed = `/${m[1]!.toLowerCase()}`;
    if (SLASH_COMMANDS.some((c) => c.cmd === typed && !c.args)) return [];
    return SLASH_COMMANDS.filter((c) => c.cmd.startsWith(typed));
  }, [text, slashDismissed]);
  const pickSlash = (i: number) => {
    const c = slash[i];
    if (!c) return;
    setText(c.args ? `${c.cmd} ` : c.cmd);
    setSlashActive(0);
    area.current?.focus();
  };

  const updateQuery = (value: string, caret: number) => {
    setQuery(findMentionQuery(value, caret));
    setActive(0);
  };

  const pick = (i: number) => {
    const c = candidates[i];
    const el = area.current;
    if (!c || !query || !el) return;
    const res = insertMention(text, query.start, el.selectionStart, c);
    pendingCaret.current = res.caret;
    setText(res.text);
    setPicks((p) => [...p, res.pick]);
    setQuery(null);
  };

  const submit = () => {
    // Slash commands are handled by the client, never posted (PLAN step 3.8).
    if (text.trim() === '/setup') {
      setText('');
      api
        .runSetup(tableId)
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
      return;
    }
    if (text.trim() === '/down') {
      // ADR 0038: the workspace's setup runner stops what setup started.
      setText('');
      api
        .setupDown(tableId)
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
      return;
    }
    if (text.trim() === '/deploy') {
      // ADR 0028: only tables with a deploy hook; the server says so otherwise.
      setText('');
      api
        .runDeploy(tableId)
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
      return;
    }
    // `/whisper <text>` or `/w <text>`: private to your AI (ADR 0034); opens the whisper panel.
    if (whisper) {
      const body = applyPicks(whisper[1] ?? '', picks).trim();
      setText('');
      setPicks([]);
      setQuery(null);
      useApp.getState().setWhisperOpen(true);
      if (body)
        useApp
          .getState()
          .sendWhisper(tableId, body)
          .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
      return;
    }
    if (text.trim() === '/sessions') {
      setText('');
      useApp.getState().setSessionsOpen(true);
      return;
    }
    // ADR 0037: `/new` (or `/new-session`) starts clean; `/compress` carries a summary over.
    if (text.trim() === '/new' || text.trim() === '/new-session' || text.trim() === '/compress') {
      const call = text.trim() === '/compress' ? api.compressSession : api.newSession;
      setText('');
      call(tableId).catch((err: unknown) =>
        setError(err instanceof Error ? err.message : String(err)),
      );
      return;
    }
    const body = applyPicks(text, picks).trim();
    const ready = files.filter((f) => f.status === 'ready' && f.attachment);
    if ((!body && ready.length === 0) || sending || tooLong || uploading) return;
    setSending(true);
    // Clear the box at once; the message shows up when the server announces it. If the send fails,
    // the text, mentions and files come back (unless something new was typed meanwhile).
    const sentText = text;
    const sentPicks = picks;
    const sentNoAi = noAi;
    setText('');
    setNoAi(false);
    setPicks([]);
    setFiles((fs) => fs.filter((f) => !ready.includes(f)));
    useDrafts.getState().save(tableId, { text: '', picks: [] });
    sendMessage(
      tableId,
      body,
      ready.map((f) => f.attachment!.id),
      { noAi: sentNoAi },
    )
      .then(() => {
        ready.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
        if (useApp.getState().draft) useApp.getState().setDraft(null);
      })
      .catch((err: unknown) => {
        setText((now) => (now === '' ? sentText : now));
        setPicks((now) => (now.length === 0 ? sentPicks : now));
        setNoAi(sentNoAi);
        setFiles((fs) => [...ready.filter((f) => !fs.includes(f)), ...fs]);
        setError(String(err));
      })
      .finally(() => {
        setSending(false);
        area.current?.focus();
      });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (slash.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashActive((a) => (a + (e.key === 'ArrowDown' ? 1 : slash.length - 1)) % slash.length);
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        pickSlash(Math.min(slashActive, slash.length - 1));
        return;
      }
      if (e.key === 'Escape') {
        setSlashDismissed(text);
        return;
      }
    }
    if (candidates.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setActive(
          (a) => (a + (e.key === 'ArrowDown' ? 1 : candidates.length - 1)) % candidates.length,
        );
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pick(active);
        return;
      }
      if (e.key === 'Escape') {
        setQuery(null);
        return;
      }
    }
    if (e.key === 'Escape' && replyTo) setReplyTo(null);
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const nameOf = (m: { kind: 'user' | 'ai'; userId: string }) =>
    m.kind === 'ai'
      ? (agents[m.userId]?.name ?? users[m.userId]?.aiName)
      : users[m.userId]?.displayName;

  const insertAt = () => {
    const el = area.current;
    if (!el) return;
    const at = el.selectionStart ?? text.length;
    const before = text.slice(0, at);
    const ins = before === '' || /\s$/.test(before) ? '@' : ' @';
    const next = before + ins + text.slice(at);
    pendingCaret.current = at + ins.length;
    setText(next);
    updateQuery(next, at + ins.length);
  };
  const uploading = files.some((f) => f.status === 'uploading');
  // ADR 0039: at an "always reply" table, show whether your AI will answer this message and why not.
  const autoReply = useApp((s) => s.tables.find((t) => t.id === tableId)?.aiReplies === 'always');
  const aiLabel = mainAgentName ?? me?.aiName ?? 'Your AI';
  const personName = (id: string) => users[id]?.displayName ?? 'someone';
  const outgoing = autoReply ? parseMentions(applyPicks(text, picks)) : [];
  const personMentioned = outgoing.find((m) => m.kind === 'user' && m.userId !== me?.id);
  const aiTagged = outgoing.some((m) => m.kind === 'ai');
  const replyPerson =
    replyTo &&
    replyTo.tableId === tableId &&
    replyTo.kind === 'chat' &&
    replyTo.authorUserId &&
    replyTo.authorUserId !== me?.id
      ? replyTo.authorUserId
      : null;
  const skipReason = personMentioned
    ? `you mentioned ${personName(personMentioned.userId)}`
    : replyPerson
      ? `it's a reply to ${personName(replyPerson)}`
      : noAi
        ? 'turned off for this message'
        : null;
  const canSend =
    !disabled &&
    !sending &&
    !tooLong &&
    !uploading &&
    (text.trim() !== '' || files.some((f) => f.status === 'ready'));

  return (
    <div className="relative mx-auto w-full max-w-4xl px-3 pb-3 md:px-4 md:pb-4">
      {slash.length > 0 && (
        <ul
          className="absolute bottom-full left-4 z-10 mb-1 w-96 max-w-[calc(100%-2rem)] overflow-hidden rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg"
          role="listbox"
          aria-label="Commands"
        >
          {slash.map((c, i) => (
            <li
              key={c.cmd}
              role="option"
              aria-selected={i === Math.min(slashActive, slash.length - 1)}
            >
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  pickSlash(i);
                }}
                className={`flex w-full items-baseline gap-3 rounded-md px-2.5 py-1.5 text-left text-sm ${i === Math.min(slashActive, slash.length - 1) ? 'bg-accent' : ''}`}
              >
                <span className="shrink-0 font-mono font-medium">
                  {c.cmd}
                  {c.args && <span className="text-muted-foreground"> …</span>}
                </span>
                <span className="truncate text-xs text-muted-foreground">{c.hint}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {candidates.length > 0 && (
        <ul
          className="absolute bottom-full left-4 z-10 mb-1 w-72 overflow-hidden rounded-lg border bg-popover py-1 text-popover-foreground shadow-lg"
          role="listbox"
        >
          {candidates.map((c, i) => (
            <li key={`${c.kind}:${c.userId}`} role="option" aria-selected={i === active}>
              <button
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(i);
                }}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm ${i === active ? 'bg-accent' : ''}`}
              >
                <span className={c.kind === 'ai' ? 'text-ai' : 'text-info'}>
                  {c.kind === 'ai' ? '✦' : '@'}
                </span>
                {c.label}
                <span className="ml-auto text-xs text-muted-foreground">
                  {c.all ? 'every opted-in AI' : c.kind === 'ai' ? 'AI' : 'person'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`rounded-xl border bg-background shadow-xs transition-colors focus-within:border-ring/60 focus-within:ring-2 focus-within:ring-ring/20 ${dragging ? 'border-ring ring-2 ring-ring/30' : ''}`}
      >
        {replyTo && (
          <div className="flex items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground">
            <ReplyIcon className="size-3.5 shrink-0" />
            <span className="truncate">
              Replying to: {renderMentions(replyTo.body, nameOf).slice(0, 120)}
            </span>
            <button
              className="ml-auto text-muted-foreground hover:text-foreground"
              onClick={() => setReplyTo(null)}
              aria-label="Cancel reply"
            >
              <X className="size-3.5" />
            </button>
          </div>
        )}
        {files.length > 0 && (
          <ul className="flex flex-wrap gap-2 border-b px-3 py-2" aria-label="Attachments">
            {files.map((f) => (
              <li
                key={f.key}
                className="relative flex items-center gap-2 rounded-lg border bg-muted/50 py-1 pl-1 pr-7 text-xs"
              >
                {f.preview ? (
                  <img src={f.preview} alt="" className="size-10 rounded object-cover" />
                ) : (
                  <FileText className="ml-1 size-5 text-muted-foreground" />
                )}
                <span className="max-w-40 truncate">{f.name}</span>
                <span className="text-muted-foreground">
                  {f.status === 'uploading' ? (
                    <LoaderCircle className="size-3.5 animate-spin" aria-label="Uploading" />
                  ) : (
                    formatBytes(f.size)
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => removeFile(f.key)}
                  className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  aria-label={`Remove ${f.name}`}
                >
                  <X className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <textarea
          ref={area}
          onPaste={(e) => {
            // Pasting a copied image or file attaches it (as in Slack); text pastes as usual.
            const pasted = [...e.clipboardData.files];
            if (pasted.length > 0 && !disabled) {
              e.preventDefault();
              addFiles(pasted);
            }
          }}
          value={text}
          disabled={disabled}
          rows={Math.min(8, Math.max(2, text.split('\n').length))}
          placeholder={
            disabled
              ? 'This table is archived.'
              : 'Message the table. @ to mention someone or an AI, / for commands.'
          }
          onChange={(e) => {
            setText(e.target.value);
            updateQuery(e.target.value, e.target.selectionStart);
            if (
              Date.now() - lastTyping.current >
              (autoReply ? TYPING_EVERY_MS_AUTO : TYPING_EVERY_MS)
            ) {
              lastTyping.current = Date.now();
              sendTyping(tableId);
            }
          }}
          onKeyDown={onKeyDown}
          onClick={(e) => updateQuery(text, e.currentTarget.selectionStart)}
          onBlur={() => setTimeout(() => setQuery(null), 100)}
          className="block w-full resize-none bg-transparent px-4 pt-3 pb-1 text-base outline-none placeholder:text-muted-foreground md:text-sm"
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          <button
            type="button"
            onClick={insertAt}
            disabled={disabled}
            className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            title="Mention someone or an AI"
            aria-label="Mention"
          >
            <AtSign className="size-4" />
          </button>
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            disabled={disabled}
            className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            title="Attach files or images (or paste / drop them)"
            aria-label="Attach files"
          >
            <Paperclip className="size-4" />
          </button>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              addFiles([...(e.target.files ?? [])]);
              e.target.value = '';
            }}
          />
          {autoReply && me && !aiTagged && (
            <button
              type="button"
              onClick={() => setNoAi((v) => !v)}
              disabled={disabled || !!personMentioned || !!replyPerson}
              aria-pressed={!skipReason}
              title={
                skipReason
                  ? `${aiLabel} won't reply: ${skipReason}`
                  : `${aiLabel} replies to this message. Click to skip it, or mention a person.`
              }
              className={cn(
                'flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs',
                skipReason
                  ? 'border-border text-muted-foreground'
                  : 'border-brand/40 bg-brand/10 text-foreground',
                !personMentioned && !replyPerson && 'hover:bg-accent',
              )}
            >
              <Bot className="size-3.5" />
              {skipReason ? `${aiLabel} won't reply` : `${aiLabel} will reply`}
            </button>
          )}
          <span className="hidden text-xs text-muted-foreground sm:inline">
            Enter to send · Shift+Enter for a new line · Markdown works (**bold**, `code`,
            ```blocks```)
          </span>
          <button
            type="button"
            onClick={submit}
            disabled={!canSend}
            className="ml-auto flex size-8 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity hover:bg-primary/90 disabled:opacity-30"
            aria-label="Send"
            title="Send"
          >
            <ArrowUp className="size-4" />
          </button>
        </div>
      </div>
      {tooLong && <div className="mt-1 text-xs text-destructive">Message is too long.</div>}
    </div>
  );
}
