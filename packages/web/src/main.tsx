import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
// ADR 0044: a service worker (that caches nothing) makes Junto installable as an app.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js').catch(() => {});
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
