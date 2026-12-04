import { useEffect, useState } from 'react';
import { useApp } from '../../stores/app';

export function TypingIndicator({ tableId }: { tableId: string }) {
  const typing = useApp((s) => s.typing[tableId]);
  const users = useApp((s) => s.users);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const names = Object.entries(typing ?? {})
    .filter(([, until]) => until > now)
    .map(([id]) => users[id]?.displayName ?? 'Someone');
  return (
    <div className="mx-auto h-5 w-full max-w-4xl px-5 text-xs text-muted-foreground">
      {names.length === 1 && `${names[0]} is typing…`}
      {names.length === 2 && `${names[0]} and ${names[1]} are typing…`}
      {names.length > 2 && 'Several people are typing…'}
    </div>
  );
}
