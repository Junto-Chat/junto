import type { DeviceStart } from '@junto/shared';
import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useApp } from '../../stores/app';
import { useGit } from '../../stores/git';

/** "Connect GitHub" with device flow (SPEC F10.3): show a code, open GitHub, poll until approved. */
export function GitHubConnect({ onClose }: { onClose: () => void }) {
  const github = useGit((s) => s.github);
  const refreshGitHub = useGit((s) => s.refreshGitHub);
  const [device, setDevice] = useState<DeviceStart | null>(null);
  const [state, setState] = useState<'idle' | 'waiting' | 'expired' | 'connected'>('idle');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (state !== 'waiting' || !device) return;
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      try {
        const r = await api.githubPoll();
        if (r.status === 'connected') {
          setState('connected');
          await refreshGitHub();
          return;
        }
        if (r.status === 'expired') {
          setState('expired');
          return;
        }
      } catch (err) {
        useApp.getState().setError(err instanceof Error ? err.message : String(err));
        setState('idle');
        return;
      }
      timer = setTimeout(() => void tick(), device.interval * 1000 + 250);
    };
    let timer = setTimeout(() => void tick(), device.interval * 1000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [state, device, refreshGitHub]);

  const start = () => {
    api
      .githubStart()
      .then((d) => {
        setDevice(d);
        setState('waiting');
      })
      .catch((err: unknown) =>
        useApp.getState().setError(err instanceof Error ? err.message : String(err)),
      );
  };
  const disconnect = () => {
    if (
      !confirm(
        'Disconnect GitHub? The git panel will stop being able to push, pull and fetch as you.',
      )
    )
      return;
    void api.githubDisconnect().then(() => refreshGitHub());
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onClick={onClose}
    >
      <div
        className="w-96 max-w-[92vw] space-y-4 rounded-xl border bg-popover text-popover-foreground p-5 text-sm shadow-lg"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Connect GitHub"
      >
        <h2 className="font-heading text-lg font-bold">GitHub</h2>
        {github && !github.configured && (
          <p className="text-muted-foreground">
            GitHub isn't set up on this server yet. The host needs to set{' '}
            <code>JUNTO_GITHUB_CLIENT_ID</code>.
          </p>
        )}
        {github?.connected && state !== 'waiting' && (
          <div className="space-y-3">
            <p>
              Connected as <span className="font-semibold">@{github.githubLogin}</span>.
              {github.needsReconnect && (
                <span className="ml-1 text-warning">GitHub refused the token: reconnect.</span>
              )}
            </p>
            <p className="text-muted-foreground">
              Push, pull and fetch from the git panel use this account, so GitHub shows you as the
              pusher.
            </p>
            <div className="flex gap-2">
              {github.needsReconnect && (
                <button
                  onClick={start}
                  className="rounded-md bg-primary text-primary-foreground px-3 py-1.5 hover:bg-primary/90"
                >
                  Reconnect
                </button>
              )}
              <button
                onClick={disconnect}
                className="rounded border border-border px-3 py-1.5 hover:bg-accent"
              >
                Disconnect
              </button>
            </div>
          </div>
        )}
        {github?.configured && !github.connected && state === 'idle' && (
          <div className="space-y-3">
            <p className="text-muted-foreground">
              Connect once so the git panel can push, pull and fetch as you, and clone private
              repos. No tokens to copy: you just approve a code on github.com.
            </p>
            <button
              onClick={start}
              className="rounded-md bg-primary text-primary-foreground px-3 py-1.5 font-medium hover:bg-primary/90"
            >
              Connect GitHub
            </button>
          </div>
        )}
        {state === 'waiting' && device && (
          <div className="space-y-3">
            <p className="text-muted-foreground">Enter this code on GitHub:</p>
            <div className="flex items-center gap-2">
              <code
                className="rounded bg-background px-3 py-2 font-mono text-2xl tracking-widest"
                data-testid="device-code"
              >
                {device.userCode}
              </code>
              <button
                onClick={() =>
                  void navigator.clipboard.writeText(device.userCode).then(() => setCopied(true))
                }
                className="rounded border border-border px-2 py-1 text-xs hover:bg-accent"
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <a
              href={device.verificationUri}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block rounded bg-primary text-primary-foreground px-3 py-1.5 font-medium hover:bg-primary/90"
            >
              Open github.com/login/device
            </a>
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="h-2 w-2 animate-pulse rounded-full bg-info" /> Waiting for you to
              approve…
            </p>
          </div>
        )}
        {state === 'expired' && (
          <div className="space-y-3">
            <p className="text-warning">The code expired or was declined.</p>
            <button
              onClick={start}
              className="rounded-md bg-primary text-primary-foreground px-3 py-1.5 hover:bg-primary/90"
            >
              Try again
            </button>
          </div>
        )}
        {state === 'connected' && (
          <p className="text-success">Connected as @{github?.githubLogin}.</p>
        )}
        <div className="flex justify-end">
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground">
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
