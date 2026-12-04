import { create } from 'zustand';

/**
 * Appearance (Settings → Profile): light, dark, or follow the system. Per browser (localStorage):
 * it's a viewing preference, not account data. public/theme-init.js applies it before first paint.
 */
export type ThemePref = 'light' | 'dark' | 'system';
export const THEME_KEY = 'junto.theme';

const media =
  typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

function readPref(): ThemePref {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch {
    // storage blocked (private mode): fall back to the system setting
  }
  return 'system';
}

const resolve = (p: ThemePref): 'light' | 'dark' =>
  p === 'system' ? (media?.matches ? 'dark' : 'light') : p;

function apply(resolved: 'light' | 'dark'): void {
  const el = document.documentElement;
  el.classList.toggle('dark', resolved === 'dark');
  el.style.colorScheme = resolved;
}

type ThemeState = {
  pref: ThemePref;
  resolved: 'light' | 'dark';
  setPref: (p: ThemePref) => void;
  /** The header's quick toggle: flip what you see now (pins light/dark). */
  toggle: () => void;
};

export const useTheme = create<ThemeState>((set, get) => {
  const pref = readPref();
  return {
    pref,
    resolved: resolve(pref),
    setPref: (p) => {
      try {
        localStorage.setItem(THEME_KEY, p);
      } catch {
        // not persisted; still applies for this page
      }
      const resolved = resolve(p);
      apply(resolved);
      set({ pref: p, resolved });
    },
    toggle: () => get().setPref(get().resolved === 'dark' ? 'light' : 'dark'),
  };
});

media?.addEventListener('change', () => {
  const { pref } = useTheme.getState();
  if (pref !== 'system') return;
  const resolved = resolve(pref);
  apply(resolved);
  useTheme.setState({ resolved });
});

/** Monaco's built-in theme for the current appearance. */
export const useMonacoTheme = (): 'vs' | 'vs-dark' =>
  useTheme((s) => (s.resolved === 'dark' ? 'vs-dark' : 'vs'));
