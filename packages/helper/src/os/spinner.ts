// A terminal spinner for the `junto` commands' slow steps, so it's clear they're working (from Stef).
// In a terminal: "⠹ Waiting for the room app to come online (12 s)" on one line, redrawn in place.
// Elsewhere (piped, CI, TERM=dumb): the label once, as a plain line. Lines printed with `say` while a
// spinner runs go above it.

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const FRAME_MS = 80;
/** Show the elapsed time once a step takes longer than this. */
const SHOW_ELAPSED_MS = 3000;

type Out = Pick<NodeJS.WriteStream, 'write'> & { isTTY?: boolean };

export type Spinner = {
  /** Change what it says it's doing. */
  set(label: string): void;
  stop(): void;
};

let active: { clear(): void; draw(): void } | null = null;

const interactive = (out: Out) =>
  !!out.isTTY && !process.env.CI && process.env.TERM !== 'dumb' && !process.env.NO_SPINNER;

/** Start a spinner. Prefer `spin`, which always stops it. */
export function startSpinner(label: string, opts: { out?: Out; now?: () => number } = {}): Spinner {
  const out = opts.out ?? process.stdout;
  const now = opts.now ?? Date.now;
  if (!interactive(out)) {
    out.write(`${label}…\n`);
    return { set: () => {}, stop: () => {} };
  }
  const started = now();
  let text = label;
  let frame = 0;
  const line = () => {
    const ms = now() - started;
    const elapsed = ms >= SHOW_ELAPSED_MS ? ` (${Math.round(ms / 1000)} s)` : '';
    return `${FRAMES[frame % FRAMES.length]} ${text}${elapsed}`;
  };
  const self = {
    clear: () => out.write('\r\x1b[2K'),
    draw: () => out.write(`\r\x1b[2K${line()}`),
  };
  const timer = setInterval(() => {
    frame++;
    self.draw();
  }, FRAME_MS);
  timer.unref?.();
  active = self;
  self.draw();
  return {
    set(next) {
      text = next;
      self.draw();
    },
    stop() {
      clearInterval(timer);
      self.clear();
      if (active === self) active = null;
    },
  };
}

/** Run `work` with a spinner showing `label`; the spinner is gone when it settles. */
export async function spin<T>(
  label: string,
  work: (s: Spinner) => Promise<T>,
  opts?: { out?: Out; now?: () => number },
): Promise<T> {
  const s = startSpinner(label, opts);
  try {
    return await work(s);
  } finally {
    s.stop();
  }
}

/** Print a line, above the spinner if one is running. */
export function say(text: string, out: Out = process.stdout): void {
  active?.clear();
  out.write(`${text}\n`);
  active?.draw();
}
