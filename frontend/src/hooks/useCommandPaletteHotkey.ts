import { useEffect, useRef } from 'react';
import { isPaletteHotkey } from '../services/commandPalette.ts';

/** Global palette hotkey (Ctrl+K / Cmd+K), registered ONCE while mounted so it works from any
 * view. It does not clash with the media/review handlers because those carry their own
 * modifier guard, and isPaletteHotkey discards OS/browser triple-modifier combos. The
 * callback lives in a ref so a new identity per render does not remount the listener. */
export function useCommandPaletteHotkey(onToggle: () => void): void {
  const handlerRef = useRef(onToggle);

  useEffect(() => {
    handlerRef.current = onToggle;
  }, [onToggle]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!isPaletteHotkey(event)) return;
      event.preventDefault();
      handlerRef.current();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
}
