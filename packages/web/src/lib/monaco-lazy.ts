// Monaco is most of the app's JavaScript (several MB). It loads the first time something needs it
// (opening a file, a diff, a change feed's diff), not when the chat opens.
import type * as MonacoNs from './monaco';

type MonacoModule = typeof MonacoNs;

let loaded: MonacoModule | null = null;
let loading: Promise<MonacoModule> | null = null;

export function loadMonaco(): Promise<MonacoModule> {
  loading ??= import('./monaco').then((m) => (loaded = m));
  return loading;
}

/** Monaco if it has loaded already (no editor models can exist before that), else null. */
export function loadedMonaco(): MonacoModule | null {
  return loaded;
}
