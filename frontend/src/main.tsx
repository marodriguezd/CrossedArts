import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App.tsx';
import './index.css';
import { ensureLocaleLoaded } from './i18n/dictionaries.ts';
import { resolveAppLanguage } from './i18n/resolveAppLanguage.ts';
import { platformAdapter } from './platform/index.ts';

// The offline shell worker is registered by `useServiceWorkerUpdate` (App), only
// in production and with a controlled update: it never takes over a running tab
// on its own.

// Start SQLite WASM + IndexedDB bootstrap in parallel with loading the active
// locale chunk so non-English users avoid an English flash while boot runs eagerly.
void platformAdapter.openDatabase().catch(() => {
  // Handled via useAppData initError / retryInit.
});

const mountApp = () => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
};

ensureLocaleLoaded(resolveAppLanguage()).then(mountApp, mountApp);
