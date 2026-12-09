import { useCallback, useEffect, useState } from 'react';

export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'crossedarts-theme';

/**
 * Reads the persisted theme. CrossedArts defaults to LIGHT/CREAM; dark/charcoal
 * is an explicit user choice.
 */
export function getStoredTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/**
 * `theme-color` (meta) por tema: el color de lienzo de cada tema, espejo en
 * hexadecimal de `--c-canvas` en `index.css` (claro `246 247 249`, oscuro
 * `18 20 24`).
 *
 * El script inline de `index.html` aplica el tema antes del primer pintado y
 * también toca este meta, pero con los valores antiguos (`#F3EEE3` crema y
 * `#1A1918`); estos son los valores canónicos de los tokens. `index.html` no
 * se toca desde aquí: el hook resincroniza el meta al montar (ver `useTheme`),
 * así que el valor antiguo solo vive hasta el primer render de React.
 */
export const THEME_COLORS: Record<ThemeMode, string> = {
  light: '#F6F7F9',
  dark: '#121418',
};

/**
 * Applies the theme to the root element and syncs the `<meta
 * name="theme-color">` with the active theme's canvas color, so the browser
 * chrome (barra de direcciones, etc.) matches the page background. The meta
 * is the same one the inline `index.html` script touches at load, with the
 * same per-mode criterion; nothing is duplicated elsewhere. Safe when the
 * meta is missing or there is no `document` (test environment): it simply
 * does nothing in that case.
 */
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

/**
 * Theme state shared across every consumer of the hook.
 *
 * `useTheme()` is used today by two different `ThemeToggle`s (header and
 * Settings) and also by the command palette. With local state per consumer, the
 * palette label would fall out of date as soon as the user toggled the theme
 * from the header button: three diverging sources of truth.
 *
 * Here there is only one. `setThemeMode` applies, persists, and notifies, while
 * `useTheme` merely subscribes. The inline `index.html` script still applies the
 * stored value before the first paint; this hook only keeps React in sync.
 */
function readMode(): ThemeMode {
  if (currentMode === null) currentMode = getStoredTheme();
  return currentMode;
}

/** Sets the theme from anywhere and notifies every subscriber. */
export function setThemeMode(mode: ThemeMode): void {
  currentMode = mode;
  applyTheme(mode);
  persistTheme(mode);
  for (const listener of listeners) listener(mode);
}

/**
 * Persistent theme state. The inline `index.html` script already applies the
 * stored value before the first paint; this hook keeps React in sync and
 * toggles it.
 */
export function useTheme(): [ThemeMode, () => void] {
  const [theme, setTheme] = useState<ThemeMode>(readMode);

  useEffect(() => {
    const listener = (mode: ThemeMode) => setTheme(mode);
    listeners.add(listener);
    // Re-syncs in case the theme changed between render and effect, and
    // re-applies the meta theme-color: the inline `index.html` script sets
    // it at load with the stale cream/charcoal values, so React corrects it
    // to the token canvas color on first mount.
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