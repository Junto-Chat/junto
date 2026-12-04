import type { Message } from '@junto/shared';

type WorkLog = NonNullable<NonNullable<NonNullable<Message['meta']>['ai']>['workLog']>;

export function formatWorked(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/**
 * A finished run's start message, where nothing was written: one line saying how long it worked and how
 * many commands it ran. Its text and commands are their own messages, below, in time order.
 */
export function WorkLogLine({
  name,
  workLog,
}: {
  message: Message;
  name: string;
  workLog: WorkLog;
}) {
  const parts = [`${name} worked for ${formatWorked(workLog.durationMs)}`];
  if (workLog.commands > 0)
    parts.push(`${workLog.commands} command${workLog.commands === 1 ? '' : 's'}`);
  return (
    <div className="px-3 py-0.5 md:mx-1">
      <span className="ml-11 inline-flex items-center gap-1 text-xs text-muted-foreground">
        {parts.join(' · ')}
      </span>
    </div>
  );
}
