import {
  formatMention,
  renderMentions,
  type Agent,
  type AiAvatar,
  type Message,
  type PublicUser,
} from '@junto/shared';
import { CircleCheck, Hammer, Reply as ReplyIcon } from 'lucide-react';
import { memo, useState, type ReactNode } from 'react';
import { formatTime } from '../../lib/format';
import { Markdown } from '../../lib/markdown';
import { agentInfo, myMainAgent, useApp } from '../../stores/app';
import { Avatar } from '../Avatar';
import { SeatsMark } from '../brand/Logo';
import { ChangesMark } from '../brand/ChangesMark';
import { ActivityLog, AiReplyFooter } from './AiParts';
import { ChangeFeedView } from './ChangeFeedView';
import { ApprovalCard } from './ApprovalCard';
import { Attachments } from './Attachments';
import type { A2uiAction } from './A2uiCard';
import { WorkLogLine } from './WorkLogLine';
import { MentionChip } from './MentionChip';
import { canReact, ReactionChips, ReactionPicker } from './Reactions';
import { api } from '../../api/client';
import type { PressDecision } from '../../lib/a2ui-blocks';

export function authorOf(
  m: Message,
  users: Record<string, PublicUser>,
  agents: Record<string, Agent> = {},
): {
  name: string;
  ai: boolean;
  avatar: string | null;
  aiAvatar?: AiAvatar | null;
  /** Junto's own system messages get the logo mark, the change feed the Changes mark. */
  junto?: boolean;
  workspace?: boolean;
} {
  if (m.kind === 'ai' || m.kind === 'ai_activity') {
    // ADR 0045: the agent that wrote it (older messages: the owner's first agent).
    const a = agentInfo({ agents, users }, m.aiAgentId ?? m.aiOwnerId ?? '');
    return { name: a?.name ?? 'AI', ai: true, avatar: null, aiAvatar: a?.avatar ?? null };
  }
  if (m.kind === 'chat' && m.authorUserId) {
    const u = users[m.authorUserId];
    return { name: u?.displayName ?? 'Unknown', ai: false, avatar: u?.avatarUrl ?? null };
  }
  // No attribution in v1 (SPEC F7): the feed just says the workspace changed.
  if (m.kind === 'change_feed')
    return { name: 'Workspace changed', ai: false, avatar: null, workspace: true };
  return { name: 'Junto', ai: false, avatar: null, junto: true };
}

const renderMention = (kind: 'user' | 'ai', userId: string) => (
  <MentionChip kind={kind} userId={userId} />
);

/**
 * A press on an AI's A2UI card: posted as a reply to the card, tagging the PRESSER's own AI, which
 * takes the thread from there (ADR 0029). Everyone may run their own AI, so this needs no new rule;
 * the card's AI sees the press as context on its next turn.
 */
function pressCard(card: Message, a: A2uiAction): void {
  const state = useApp.getState();
  const { me, users, agents, sendMessage, setReplyTo, setError } = state;
  const owner = card.aiOwnerId;
  if (!me || !owner) return;
  // A card in a whisper (ADR 0034) answers in the whisper, except the post-to-table choices.
  if (card.privateTo) return pressWhisperCard(card, a);
  const ctx = Object.keys(a.context ?? {}).length
    ? ` with \`${JSON.stringify(a.context).slice(0, 500)}\``
    : '';
  const cardAi = agentInfo({ agents, users }, card.aiAgentId ?? owner)?.name ?? 'an AI';
  const whose = owner === me.id ? 'your' : `${cardAi}'s`;
  // The press goes to the presser's main agent at this table (ADR 0045).
  const mine = myMainAgent(state, card.tableId)?.id ?? me.id;
  const body = `${formatMention('ai', mine)} I pressed **${a.name}** on ${whose} card${ctx}.`;
  setReplyTo(card);
  sendMessage(card.tableId, body).catch((e: unknown) => setError(String(e)));
}

function pressWhisperCard(card: Message, a: A2uiAction): void {
  const { sendWhisper, setDraft, setWhisperOpen, setError } = useApp.getState();
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  const text = typeof a.context?.text === 'string' ? a.context.text.trim() : '';
  if (a.name === 'post_to_table' && text) {
    void api.shareWhisper(card.tableId, text).catch(fail);
    return;
  }
  if (a.name === 'post_as_me' && text) {
    setDraft({ tableId: card.tableId, nonce: Date.now(), text, picks: [] });
    setWhisperOpen(false);
    return;
  }
  if (a.name === 'not_now') return;
  const ctx = Object.keys(a.context ?? {}).length
    ? ` with \`${JSON.stringify(a.context).slice(0, 500)}\``
    : '';
  sendWhisper(card.tableId, `I pressed **${a.name}** on your card${ctx}.`).catch(fail);
}

export type OpenFileFn = (tableId: string, path: string, line: number) => void;
let openFileHandler: OpenFileFn | undefined;
/** The workspace registers how to open a file (keeps Monaco out of the chat components). */
export function setOpenFileHandler(fn: OpenFileFn): void {
  openFileHandler = fn;
}

export const MessageItem = memo(function MessageItem({
  message,
  compact,
  pressed,
}: {
  message: Message;
  compact: boolean;
  /**
   * A press on an AI's card: shown as the decision it announces, not the raw "I pressed …" text.
   * A prop, not read from context: the decisions are rebuilt on every chat update, and a context read
   * here would redraw every message each time (an AI streaming = the whole chat ~7×/s).
   */
  pressed?: PressDecision | undefined;
}) {
  const users = useApp((s) => s.users);
  const agents = useApp((s) => s.agents);
  const setReplyTo = useApp((s) => s.setReplyTo);
  const parent = useApp((s) =>
    message.replyTo
      ? s.messages[message.tableId]?.items.find((m) => m.id === message.replyTo)
      : undefined,
  );
  const [feedOpen, setFeedOpen] = useState(false);
  const author = authorOf(message, users, agents);
  const system = message.kind === 'system' || message.kind === 'change_feed';
  const workLog = message.kind === 'ai' ? message.meta?.ai?.workLog : undefined;
  if (workLog) return <WorkLogLine message={message} name={author.name} workLog={workLog} />;

  return (
    <div
      className={`group relative flex gap-3 rounded-lg px-3 hover:bg-muted/60 md:mx-1 ${compact ? 'py-0.5' : 'pt-2.5 pb-1'}`}
    >
      <div className="w-8 shrink-0">
        {!compact &&
          (author.junto || author.workspace ? (
            <div
              aria-hidden
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand/15"
            >
              {author.junto ? (
                <SeatsMark className="size-5 overflow-visible text-primary" />
              ) : (
                <ChangesMark className="size-[18px] text-primary" />
              )}
            </div>
          ) : (
            <Avatar
              name={author.name}
              url={author.avatar}
              ai={author.ai}
              aiAvatar={author.aiAvatar}
            />
          ))}
      </div>
      <div className="min-w-0 flex-1">
        {message.replyTo && (
          <div className="mb-0.5 truncate border-l-2 border-border pl-2 text-xs text-muted-foreground">
            {parent ? (
              <>
                <span className="font-medium text-muted-foreground">
                  {authorOf(parent, users, agents).name}
                </span>{' '}
                {renderMentions(parent.body, (m) =>
                  m.kind === 'ai'
                    ? agentInfo({ agents, users }, m.userId)?.name
                    : users[m.userId]?.displayName,
                ).slice(0, 140)}
              </>
            ) : (
              'replying to an earlier message'
            )}
          </div>
        )}
        {!compact && (
          <div className="flex items-baseline gap-2">
            <span
              className={`text-sm font-semibold ${author.ai ? 'text-ai' : system ? 'text-muted-foreground' : 'text-foreground'}`}
            >
              {author.name}
            </span>
            <time
              className="text-xs text-muted-foreground"
              dateTime={new Date(message.createdAt).toISOString()}
            >
              {formatTime(message.createdAt)}
            </time>
          </div>
        )}
        <div
          className={`text-sm leading-relaxed ${system ? 'text-muted-foreground' : 'text-foreground'}`}
        >
          {message.kind === 'ai_activity' ? (
            <ActivityLog message={message} />
          ) : pressed ? (
            <p className="inline-flex items-center gap-1.5 text-muted-foreground">
              <CircleCheck className="size-3.5 shrink-0 text-success" aria-hidden />
              <span>
                Chose <span className="font-semibold text-foreground">“{pressed.label}”</span>
                {pressed.cardOwnerId && users[pressed.cardOwnerId]
                  ? ` on ${users[pressed.cardOwnerId]!.aiName}'s card`
                  : ''}
              </span>
            </p>
          ) : (
            <Collapsible long={message.body.length > 3000 || message.body.split('\n').length > 40}>
              <Markdown
                text={message.body}
                renderMention={renderMention}
                onFileLink={(path, line) => openFileHandler?.(message.tableId, path, line)}
                {...(message.kind === 'ai'
                  ? {
                      ais: Object.values(agents),
                      a2ui: {
                        streaming: message.meta?.ai?.streaming === true,
                        messageId: message.id,
                        onAction: (a: A2uiAction) => pressCard(message, a),
                      },
                    }
                  : {})}
              />
            </Collapsible>
          )}
          {message.kind === 'ai' && <AiReplyFooter message={message} />}
          {message.meta?.changeFeed && (
            <button
              onClick={() => setFeedOpen(true)}
              className="mt-1 inline-flex h-7 items-center rounded-md border bg-background px-2.5 text-xs font-medium shadow-xs hover:bg-accent"
            >
              View changes
            </button>
          )}
          {feedOpen && message.meta?.changeFeed && (
            <ChangeFeedView
              tableId={message.tableId}
              sid={message.meta.changeFeed.snapshotIds.at(-1)!}
              from={
                message.meta.changeFeed.snapshotIds.length > 1
                  ? message.meta.changeFeed.snapshotIds[0]
                  : undefined
              }
              onClose={() => setFeedOpen(false)}
            />
          )}
          {message.meta?.attachments && message.meta.attachments.length > 0 && (
            <Attachments items={message.meta.attachments} />
          )}
          {message.meta?.approval && <ApprovalCard approval={message.meta.approval} />}
          {message.meta?.build?.state === 'waiting' && (
            // ADR 0033: the conversation concluded in planning mode; anyone can start the build phase.
            <button
              type="button"
              onClick={() =>
                void api
                  .collabBuild(message.tableId, message.id)
                  .catch((e: unknown) =>
                    useApp.getState().setError(e instanceof Error ? e.message : String(e)),
                  )
              }
              className="mt-1.5 inline-flex h-7 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground hover:bg-brand/90"
            >
              <Hammer className="size-3.5" />
              Let them build
            </button>
          )}
          {message.meta?.handoff && (
            <details className="mt-1">
              <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                Handoff summary
              </summary>
              <pre className="mt-1 whitespace-pre-wrap rounded border border-border bg-background p-2 text-xs text-foreground">
                {message.meta.handoff.summary}
              </pre>
            </details>
          )}
          {message.meta?.setup && (
            // Untrusted output from the workspace: plain text only, never Markdown or HTML.
            <details className="mt-1" open={message.meta.setup.state === 'failed'}>
              <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                Output{message.meta.setup.outputTruncated ? ' (last 64 KB)' : ''}
              </summary>
              <pre className="mt-1 max-h-80 overflow-auto rounded border border-border bg-background p-2 font-mono text-xs whitespace-pre-wrap text-foreground">
                {message.meta.setup.output || '(no output yet)'}
              </pre>
            </details>
          )}
        </div>
        <ReactionChips message={message} />
      </div>
      {(canReact(message) || !message.privateTo) && (
        <div className="absolute right-3 -top-3 hidden items-center rounded-md border bg-background text-xs text-muted-foreground shadow-sm group-hover:inline-flex group-focus-within:inline-flex [&:has([aria-expanded=true])]:inline-flex [@media(hover:none)]:top-1 [@media(hover:none)]:inline-flex [@media(hover:none)]:border-0 [@media(hover:none)]:bg-transparent [@media(hover:none)]:shadow-none">
          {canReact(message) && <ReactionPicker message={message} />}
          {/* No public reply to a whisper (ADR 0034). */}
          {!message.privateTo && (
            <button
              onClick={() => setReplyTo(message)}
              className="inline-flex items-center gap-1 px-2 py-1 hover:text-foreground"
            >
              <ReplyIcon className="size-3.5" />
              <span className="[@media(hover:none)]:sr-only">Reply</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
});

/** Very long messages show in full; anyone can fold one away themselves (from Sam). */
function Collapsible({ long, children }: { long: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  if (!long) return <>{children}</>;
  return (
    <div>
      <div
        className={
          open
            ? ''
            : 'max-h-80 overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]'
        }
      >
        {children}
      </div>
      <button
        onClick={() => setOpen(!open)}
        className="mt-0.5 text-xs font-medium text-brand hover:underline"
      >
        {open ? 'Collapse' : 'Show more'}
      </button>
    </div>
  );
}
