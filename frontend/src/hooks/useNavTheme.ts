import { useCallback, useEffect, useState } from 'react';

export type NavTheme = 'legacy' | 'new';

const STORAGE_KEY = 'crossedarts-nav-theme';

/** Persisted navigation theme, the appearance axis orthogonal to light/dark:
 * `legacy` is the shipped sidebar + hamburger drawer, `new` is the fleet's
 * canonical floating bar. CrossedArts defaults to LEGACY; the new theme is an
 * explicit user choice in Settings → Appearance. Mirrors hooks/useTheme.ts:
 * one shared source of truth, so the Settings switch and the Shell never
 * disagree. */
export function getStoredNavTheme(): NavTheme {
  if (typeof window === 'undefined') return 'legacy';
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === 'new' ? 'new' : 'legacy';
  } catch {
    return 'legacy';
  }
}

export function persistNavTheme(theme: NavTheme): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Storage unavailable: the theme stays in effect for the session.
  }
}

type NavThemeListener = (theme: NavTheme) => void;

const listeners = new Set<NavThemeListener>();
let currentNavTheme: NavTheme | null = null;

function readNavTheme(): NavTheme {
  if (currentNavTheme === null) currentNavTheme = getStoredNavTheme();
  return currentNavTheme;
}

export function setNavTheme(theme: NavTheme): void {
  currentNavTheme = theme;
  persistNavTheme(theme);
  for (const listener of listeners) listener(theme);
}

export function useNavTheme(): [NavTheme, (theme: NavTheme) => void] {
  const [navTheme, setNavThemeState] = useState<NavTheme>(readNavTheme);

  useEffect(() => {
    const listener = (theme: NavTheme) => setNavThemeState(theme);
    listeners.add(listener);
    setNavThemeState(readNavTheme());
    return () => {
      listeners.delete(listener);
    };
  }, []);

  const setTheme = useCallback((theme: NavTheme) => {
    setNavTheme(theme);
  }, []);

  return [navTheme, setTheme];
}
