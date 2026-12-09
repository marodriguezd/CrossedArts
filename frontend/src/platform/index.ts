/**
 * Platform selector. The adapter is chosen from the runtime environment
 * only here — never with an `if (isTauri)` at a call site:
 *
 * - inside the Tauri webview (`window.__TAURI_INTERNALS__` exists) the
 *   native `TauriAdapter` owns the SQLite file;
 * - inside the Capacitor shell (`Capacitor.isNativePlatform()`) the
 *   `CapacitorAdapter` runs the app on the device (local WebAdapter
 *   composition, or the hub client when a hub is configured);
 * - served by the hub on port 18731, the `HubAdapter` syncs the whole
 *   database with the desktop PC over `fetch`;
 * - anywhere else, the `WebAdapter` (SQLite WASM + IndexedDB).
 *
 * `resolveAdapterKind` is the pure, testable form of the decision; the
 * hub client reports kind `web` because `PlatformKind` has no `hub`
 * member (the only interface extension of step 2 is the `hub-pairing`
 * failure code). Call sites use this selector (or the exported
 * singleton) and never import `dbBridge` or `localMediaService`
 * directly for storage, files or media.
 */

import type { PlatformAdapter } from './platformAdapter.ts';
import { webAdapter } from './webAdapter.ts';
import { tauriAdapter } from './tauriAdapter.ts';
import { hubAdapter } from './hubAdapter.ts';
import { capacitorAdapter } from './capacitorAdapter.ts';
import { capacitorPlugins } from './capacitorPlugins.ts';

export { WebAdapter, webAdapter } from './webAdapter.ts';
export { TauriAdapter, tauriAdapter } from './tauriAdapter.ts';
export { HubAdapter, hubAdapter, pairHub, HUB_TOKEN_STORAGE_KEY } from './hubAdapter.ts';
export {
  CapacitorAdapter,
  capacitorAdapter,
  CAPACITOR_MEDIA_FOLDER,
  type CapacitorMode
} from './capacitorAdapter.ts';
export * from './platformAdapter.ts';

/** Hub port the Rust server listens on (contract §6). */
export const HUB_PORT = '18731';

/**
 * Pure form of the selector decision, for tests: Tauri wins, then the
 * Capacitor native shell (it loads local assets, never the hub port),
 * then the hub port, then the web. `hub` here names the adapter, not
 * `PlatformKind`: the hub client reports kind `web` because that union
 * has no `hub` member.
 */
export type SelectedAdapter = 'tauri' | 'capacitor' | 'hub' | 'web';

export function resolveAdapterKind(
  isTauri: boolean,
  port: string,
  isCapacitorNative = false
): SelectedAdapter {
  if (isTauri) return 'tauri';
  if (isCapacitorNative) return 'capacitor';
  if (port === HUB_PORT) return 'hub';
  return 'web';
}

/** True when this page runs inside the Tauri webview. */
function isTauriWindow(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** True when this page runs inside the Capacitor native shell. */
function isCapacitorNativeWindow(): boolean {
  return capacitorPlugins.isNativePlatform();
}

/** True when this page was served by the hub (port 18731). */
function isHubClientWindow(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.location !== 'undefined' &&
    window.location.port === HUB_PORT
  );
}

/** The adapter for this platform. */
export const platformAdapter: PlatformAdapter = isTauriWindow()
  ? tauriAdapter
  : isCapacitorNativeWindow()
    ? capacitorAdapter
    : isHubClientWindow()
      ? hubAdapter
      : webAdapter;

/** Returns the adapter for this platform. */
export function getPlatformAdapter(): PlatformAdapter {
  return platformAdapter;
}

/**
 * Pairing entry point for the init-failure screen (`HubPairing`'s
 * `onPair`). Only the Capacitor shell needs one: its hub lives on
 * another origin, so the pairing screen's default same-origin
 * `POST /api/pair` could never reach it — the adapter pairs against
 * the configured hub URL instead. Undefined everywhere else (the
 * browser hub client pairs against its own origin, the desktop and
 * local web never pair).
 */
export const platformPairWithHub: ((code: string) => Promise<void>) | undefined =
  platformAdapter === capacitorAdapter
    ? (code: string) => capacitorAdapter.pairWithHub(code)
    : undefined;
