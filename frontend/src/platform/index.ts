/**
 * Platform selector. The adapter is chosen from the runtime environment
 * only here — never with an `if (isTauri)` at a call site:
 *
 * - inside the Tauri webview (`window.__TAURI_INTERNALS__` exists) the
 *   native `TauriAdapter` owns the SQLite file;
 * - served by the hub on port 18731, the `HubAdapter` syncs the whole
 *   database with the desktop PC over `fetch`;
 * - anywhere else, the `WebAdapter` (SQLite WASM + IndexedDB).
 *
 * `resolveAdapterKind` is the pure, testable form of the decision; the
 * hub client reports kind `web` because `PlatformKind` has no `hub`
 * member (the only interface extension of this step is the
 * `hub-pairing` failure code). Call sites use this selector (or the
 * exported singleton) and never import `dbBridge` or
 * `localMediaService` directly for storage, files or media.
 */

import type { PlatformAdapter } from './platformAdapter.ts';
import { webAdapter } from './webAdapter.ts';
import { tauriAdapter } from './tauriAdapter.ts';
import { hubAdapter } from './hubAdapter.ts';

export { WebAdapter, webAdapter } from './webAdapter.ts';
export { TauriAdapter, tauriAdapter } from './tauriAdapter.ts';
export { HubAdapter, hubAdapter, pairHub, HUB_TOKEN_STORAGE_KEY } from './hubAdapter.ts';
export * from './platformAdapter.ts';

/** Hub port the Rust server listens on (contract §6). */
export const HUB_PORT = '18731';

/**
 * Pure form of the selector decision, for tests: Tauri wins over the
 * hub port (a Tauri webview is never served from 18731 in practice,
 * but the order is fixed so the answer is never ambiguous). `hub` here
 * names the adapter, not `PlatformKind`: the hub client reports kind
 * `web` because that union has no `hub` member.
 */
export type SelectedAdapter = 'tauri' | 'hub' | 'web';

export function resolveAdapterKind(isTauri: boolean, port: string): SelectedAdapter {
  if (isTauri) return 'tauri';
  if (port === HUB_PORT) return 'hub';
  return 'web';
}

/** True when this page runs inside the Tauri webview. */
function isTauriWindow(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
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
  : isHubClientWindow()
    ? hubAdapter
    : webAdapter;

/** Returns the adapter for this platform. */
export function getPlatformAdapter(): PlatformAdapter {
  return platformAdapter;
}
