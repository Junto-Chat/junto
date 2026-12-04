import { useSyncExternalStore } from 'react';

const MOBILE = '(max-width: 767px)';

function subscribe(query: string) {
  return (cb: () => void) => {
    const m = window.matchMedia(query);
    m.addEventListener('change', cb);
    return () => m.removeEventListener('change', cb);
  };
}

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    subscribe(query),
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** Phones (and very narrow windows): sidebar and workspace become sheets. Tailwind's `md` breakpoint. */
export const useIsMobile = (): boolean => useMedia(MOBILE);
