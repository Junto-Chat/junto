import type { ApprovalMeta } from '@junto/shared';
import { Check, CircleCheck, CircleX, Clock, LoaderCircle, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api/client';
import { useApp } from '../../stores/app';
import { Button } from '../ui/button';

/**
 * Approve / Decline under an AI's request to push the default branch or redeploy (ADR 0028).
 * Only the AI's owner gets the buttons; everyone else sees the state. The server enforces both.
 */
export function ApprovalCard({ approval }: { approval: ApprovalMeta }) {
  const meId = useApp((s) => s.me?.id);
  const [busy, setBusy] = useState(false);
  const decide = (approve: boolean) => {
    setBusy(true);
    api
      .decideApproval(approval.id, approve)
      .catch((e: unknown) => useApp.getState().setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };
  if (approval.state === 'pending') {
    if (approval.ownerId !== meId) {
      return <div className="mt-1 text-xs text-muted-foreground">Waiting for approval.</div>;
    }
    return (
      <div className="mt-1.5 flex gap-2">
        <Button size="xs" variant="default" disabled={busy} onClick={() => decide(true)}>
          <Check />
          {approval.kind === 'push' ? `Push ${approval.branch ?? ''}` : 'Deploy'}
        </Button>
        <Button size="xs" variant="outline" disabled={busy} onClick={() => decide(false)}>
          <X />
          Decline
        </Button>
      </div>
    );
  }
  const icon = {
    queued: <Clock className="size-3.5" />,
    running: <LoaderCircle className="size-3.5 animate-spin" />,
    done: <CircleCheck className="size-3.5 text-success" />,
    failed: <CircleX className="size-3.5 text-destructive" />,
    declined: <X className="size-3.5" />,
  }[approval.state];
  const label = {
    queued: 'Waiting for the push',
    running: 'Running…',
    done: 'Done',
    failed: 'Failed',
    declined: 'Declined',
  }[approval.state];
  return (
    <div className="mt-1 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      {icon}
      {label}
    </div>
  );
}
