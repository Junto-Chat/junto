import type { MentionKind } from '@junto/shared';
import { Check, Copy } from 'lucide-react';
import { lazy, Suspense, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import { remarkFileLinks } from './remark-file-links';
import { remarkMentions, type AiName } from './remark-mentions';
import type { A2uiAction } from '../components/chat/A2uiCard';

// A2UI cards (proof of concept): loaded only when a reply contains one.
const A2uiCard = lazy(() => import('../components/chat/A2uiCard'));

/** ```a2ui blocks and ```card templates in AI replies render as interactive cards. */
export type A2uiOptions = {
  onAction?: (action: A2uiAction) => void;
  streaming?: boolean;
  /** The reply holding the card (to tell whether a newer card replaced it). */
  messageId?: string;
};

type HastNode = {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};
const textOf = (n: HastNode): string =>
  n.type === 'text' ? (n.value ?? '') : (n.children ?? []).map(textOf).join('');

export type MentionRenderer = (kind: MentionKind, userId: string) => ReactNode;

/**
 * Chat Markdown (GFM + highlighting + mention chips). Safety: no raw HTML (no rehype-raw), and
 * react-markdown's default URL filter drops javascript: links. External links open in a new tab.
 */
export type FileLinkHandler = (path: string, line: number) => void;

export function Markdown({
  text,
  renderMention,
  onFileLink,
  a2ui,
  ais,
}: {
  text: string;
  renderMention: MentionRenderer;
  onFileLink?: FileLinkHandler;
  /** Only AI replies pass this; elsewhere ```a2ui stays a code block. */
  a2ui?: A2uiOptions;
  /** Only AI replies pass this: a plain "@Name" of one of these becomes a chip. */
  ais?: AiName[];
}) {
  const components: Components = {
    pre: ({ node, children, ...rest }) => {
      const code = (node as HastNode | undefined)?.children?.[0];
      const cls = code?.properties?.className;
      const lang = !Array.isArray(cls)
        ? null
        : cls.includes('language-a2ui')
          ? 'a2ui'
          : cls.includes('language-card')
            ? 'card'
            : null;
      if (a2ui && code?.tagName === 'code' && lang) {
        const source = textOf(code).trim();
        let complete = true;
        try {
          JSON.parse(source);
        } catch {
          complete = false;
        }
        if (!complete && a2ui.streaming)
          return <div className="my-1 text-xs text-muted-foreground">Drawing card…</div>;
        return (
          <Suspense
            fallback={<div className="my-1 text-xs text-muted-foreground">Loading card…</div>}
          >
            <A2uiCard
              key={source}
              source={source}
              lang={lang}
              onAction={a2ui.onAction}
              messageId={a2ui.messageId}
            />
          </Suspense>
        );
      }
      // Code blocks get a copy button (the raw text, not the highlighted markup).
      const raw = code?.tagName === 'code' ? textOf(code) : '';
      return (
        <div className="group/code relative">
          <pre {...rest}>{children}</pre>
          {raw && <CopyButton text={raw} />}
        </div>
      );
    },
    img: ({ src, alt, title }) => (
      <img
        src={src}
        alt={alt}
        title={title}
        loading="lazy"
        decoding="async"
        className="max-h-64 max-w-full object-contain"
      />
    ),
    a: ({ href, children }) => (
      <a href={href} target="_blank" rel="noopener noreferrer" className="text-info underline">
        {children}
      </a>
    ),
    span: ({ node, children, ...rest }) => {
      const fileLink = node?.properties?.dataFileLink;
      if (typeof fileLink === 'string' && onFileLink) {
        const i = fileLink.lastIndexOf(':');
        const path = fileLink.slice(0, i);
        const line = Number(fileLink.slice(i + 1));
        return (
          <button
            type="button"
            className="rounded bg-accent px-1 font-mono text-[0.85em] text-info hover:underline"
            onClick={() => onFileLink(path, line)}
            title={`Open ${path} at line ${line}`}
          >
            {children}
          </button>
        );
      }
      const mention = node?.properties?.dataMention;
      if (typeof mention === 'string') {
        const [kind, userId] = mention.split(':') as [MentionKind, string];
        return <>{renderMention(kind, userId)}</>;
      }
      return <span {...rest}>{children}</span>;
    },
  };
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, [remarkMentions, { ais }], remarkFileLinks]}
        rehypePlugins={[[rehypeHighlight, { detect: false }]]}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

/** Copies a code block; shown on hover (always on touch screens). */
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() =>
        void navigator.clipboard.writeText(text.replace(/\n$/, '')).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        })
      }
      className="absolute top-1.5 right-1.5 inline-flex h-7 items-center gap-1 rounded-md border bg-background/90 px-2 text-xs text-muted-foreground opacity-0 shadow-xs transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/code:opacity-100 [@media(hover:none)]:opacity-100"
      aria-label={copied ? 'Copied' : 'Copy code'}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}
