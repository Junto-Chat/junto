import type { Message } from '@junto/shared';

/**
 * A soft "ping" when someone else's message arrives while the tab is in the background. Synthesised with Web Audio (no asset), quiet,
 * throttled, and switchable per browser in Settings → Profile (stored in localStorage, default on).
 */
const STORAGE_KEY = 'junto.sound';
/** Bursts (several messages at once) make one ping, not a chord. */
const MIN_GAP_MS = 1500;

let ctx: AudioContext | null = null;
let lastPingAt = 0;

export function soundEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setSoundEnabled(on: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off');
  } catch {
    /* storage unavailable: nothing to persist */
  }
}

/** New chat or AI messages by anyone but me (or my AI). System messages (setup etc.) stay silent. */
export function shouldPing(m: Message, meId: string): boolean {
  if (m.kind === 'chat') return m.authorUserId !== meId;
  if (m.kind === 'ai') return m.aiOwnerId !== meId;
  return false;
}

/**
 * Browsers only allow audio after a user gesture, so the AudioContext is created (or resumed) on the
 * first click or key press. Call once at startup.
 */
export function primeSound(): void {
  const unlock = () => {
    try {
      ctx ??= new AudioContext();
      if (ctx.state === 'suspended') void ctx.resume();
    } catch {
      /* no Web Audio: pings are skipped */
    }
  };
  window.addEventListener('pointerdown', unlock, { once: true });
  window.addEventListener('keydown', unlock, { once: true });
}

export function ping(now = Date.now()): void {
  if (
    !document.hidden ||
    !ctx ||
    ctx.state !== 'running' ||
    !soundEnabled() ||
    now - lastPingAt < MIN_GAP_MS
  )
    return;
  lastPingAt = now;
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(880, t);
  osc.frequency.exponentialRampToValueAtTime(660, t + 0.12);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.06, t + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + 0.3);
}
