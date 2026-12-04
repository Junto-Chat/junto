import type { Invite } from '@junto/shared';
import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useApp } from '../../stores/app';
import { X } from 'lucide-react';
import { Button } from '../ui/button';

/** "Invite" (SPEC F10.5): a ready-to-send message with this server's install command. */
export function InviteDialog({ onClose }: { onClose: () => void }) {
  const isHost = useApp((s) => s.me?.isHost ?? false);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [link, setLink] = useState('');
  const [copied, setCopied] = useState(false);
  const load = () =>
    void api
      .invite()
      .then(setInvite)
      .catch(() => {});
  useEffect(load, []);

  const saveLink = () => {
    api
      .setInviteLink(link.trim())
      .then(() => {
        setLink('');
        load();
      })
      .catch((e: unknown) =>
        useApp.getState().setError(e instanceof Error ? e.message : String(e)),
      );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        className="w-[34rem] max-w-full space-y-3 rounded-xl border bg-popover text-popover-foreground p-5 text-sm shadow-lg"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Invite a teammate"
      >
        <div className="flex items-center">
          <h2 className="font-heading text-lg font-bold">Invite a teammate</h2>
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
        {invite && !invite.tailnetLinkSet && (
          <div className="space-y-2 rounded border border-warning/40 bg-warning/10 p-3 text-xs text-warning">
            {isHost ? (
              <>
                <p>
                  Add your Tailscale invite link once: admin console →{' '}
                  <a
                    className="underline"
                    href="https://login.tailscale.com/admin/users"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Users
                  </a>{' '}
                  → Invite users → copy the link.
                </p>
                <div className="flex gap-2">
                  <input
                    value={link}
                    onChange={(e) => setLink(e.target.value)}
                    placeholder="https://login.tailscale.com/…"
                    className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1"
                  />
                  <button
                    onClick={saveLink}
                    className="rounded bg-warning/20 px-2 py-1 hover:bg-warning"
                  >
                    Save
                  </button>
                </div>
              </>
            ) : (
              <p>
                The host hasn't added the Tailscale invite link yet; they'll need to send it to your
                teammate.
              </p>
            )}
          </div>
        )}
        <pre className="whitespace-pre-wrap rounded bg-background p-3 text-xs text-foreground">
          {invite?.text ?? 'Loading…'}
        </pre>
        {/* ADR 0022: only people in group:junto can reach the Room. */}
        <p className="text-xs text-muted-foreground">
          {isHost ? 'Once they accept the tailnet invite, add' : 'The host also needs to add'} their
          tailnet login to <code className="text-foreground">group:junto</code> in the{' '}
          <a
            className="underline"
            href="https://login.tailscale.com/admin/acls/file"
            target="_blank"
            rel="noopener noreferrer"
          >
            tailnet policy
          </a>
          , or they won't be able to reach the Room.
        </p>
        <button
          disabled={!invite}
          onClick={() =>
            invite && void navigator.clipboard.writeText(invite.text).then(() => setCopied(true))
          }
          className="rounded-md bg-primary text-primary-foreground px-3 py-1.5 font-medium hover:bg-primary/90 disabled:opacity-40"
        >
          {copied ? 'Copied' : 'Copy message'}
        </button>
      </div>
    </div>
  );
}
