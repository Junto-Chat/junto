import { lazy, Suspense, type ComponentProps } from 'react';
import { loadMonaco } from '../../lib/monaco-lazy';

// The editor components, loaded with Monaco itself on first use (configured before they mount).
const LazyEditor = lazy(() =>
  loadMonaco().then(() => import('@monaco-editor/react').then((m) => ({ default: m.Editor }))),
);
const LazyDiffEditor = lazy(() =>
  loadMonaco().then(() => import('@monaco-editor/react').then((m) => ({ default: m.DiffEditor }))),
);

const loadingNote = <div className="p-3 text-xs text-muted-foreground">Loading editor…</div>;

export function Editor(props: ComponentProps<typeof LazyEditor>) {
  return (
    <Suspense fallback={loadingNote}>
      <LazyEditor {...props} />
    </Suspense>
  );
}

export function DiffEditor(props: ComponentProps<typeof LazyDiffEditor>) {
  return (
    <Suspense fallback={loadingNote}>
      <LazyDiffEditor {...props} />
    </Suspense>
  );
}
