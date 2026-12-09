/**
 * Platform selector. Today the adapter is always the `WebAdapter`; the
 * routing phase will make `getPlatformAdapter()` return the `TauriAdapter`
 * or `CapacitorAdapter` when the app runs there. Call sites use this
 * selector (or the exported singleton) and never import `dbBridge` or
 * `localMediaService` directly for storage, files or media.
 */

import type { PlatformAdapter } from './platformAdapter.ts';
import { webAdapter } from './webAdapter.ts';

export { WebAdapter, webAdapter } from './webAdapter.ts';
export * from './platformAdapter.ts';

/** The adapter for this platform. Today always the web one. */
export const platformAdapter: PlatformAdapter = webAdapter;

/** Returns the adapter for this platform. */
export function getPlatformAdapter(): PlatformAdapter {
  return platformAdapter;
}
