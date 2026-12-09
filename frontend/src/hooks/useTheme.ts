import { useCallback, useEffect, useState } from 'react';

export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'crossedarts-theme';

/** Persisted theme. CrossedArts defaults to LIGHT; dark is an explicit user choice. */
export function getStoredTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/** `theme-color` meta per theme: hex mirror of `--c-canvas` in index.css. The inline
 * index.html script sets it before first paint with STALE values; useTheme re-syncs it
 * on mount, so the stale value only lives until the first React render. */
export const THEME_COLORS: Record<ThemeMode, string> = {
  light: '#F6F7F9',
  dark: '#121418',
};

/** Applies the theme to the root element and syncs the theme-color meta with the canvas
 * color. Safe when the meta or `document` is missing (tests): it does nothing. */
export function applyTheme(mode: ThemeMode): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = mode;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLORS[mode]);
}

export function persistTheme(mode: ThemeMode): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Storage unavailable: the theme stays in effect for the session.
  }
}

type ThemeListener = (mode: ThemeMode) => void;

const listeners = new Set<ThemeListener>();
let currentMode: ThemeMode | null = null;

/** Theme state shared by EVERY consumer (two ThemeToggles + palette): with per-consumer
 * local state their labels diverged. Here setThemeMode applies, persists and notifies;
 * useTheme only subscribes. The inline script still pre-applies before first paint. */
function readMode(): ThemeMode {
  if (currentMode === null) currentMode = getStoredTheme();
  return currentMode;
}

export function setThemeMode(mode: ThemeMode): void {
  currentMode = mode;
  applyTheme(mode);
  persistTheme(mode);
  for (const listener of listeners) listener(mode);
}

export function useTheme(): [ThemeMode, () => void] {
  const [theme, setTheme] = useState<ThemeMode>(readMode);

  useEffect(() => {
    const listener = (mode: ThemeMode) => setTheme(mode);
    listeners.add(listener);
    // Re-syncs on mount and re-applies the meta: the inline index.html script set it with
    // the stale cream/charcoal values, so React corrects it to the token canvas color.
    applyTheme(readMode());
    setTheme(readMode());
    return () => {
      listeners.delete(listener);
    };
  }, []);

  const toggle = useCallback(() => {
    setThemeMode(readMode() === 'dark' ? 'light' : 'dark');
  }, []);

  return [theme, toggle];
}
