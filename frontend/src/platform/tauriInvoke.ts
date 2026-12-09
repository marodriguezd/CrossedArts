/**
 * Thin wrapper over the Tauri v2 JS API (`@tauri-apps/api`).
 *
 * Every Tauri call the adapters make goes through this module, so tests
 * can inject a fake `invoke` (and a fake `convertFileSrc` / `listen`)
 * without the adapters ever importing `@tauri-apps/api` directly. The
 * production implementations below are one-line forwards; there is no
 * logic here to drift from the real API.
 */

import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/** The shape of `invoke`: command name plus a JSON argument object. */
export type TauriInvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/** The shape of `convertFileSrc`: absolute path to an `asset://` URL. */
export type TauriConvertFileSrcFn = (filePath: string, protocol?: string) => string;

/** The shape of `listen`: subscribe to a Tauri event, get an unlisten fn. */
export type TauriListenFn = (
  event: string,
  handler: (event: { payload: unknown }) => void
) => Promise<() => void>;

/** Calls a Rust command. Rejects with the Rust error string on failure. */
export async function invokeTauri(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  return invoke(cmd, args);
}

/** Turns an absolute native path into a playable `asset://` URL. */
export function convertFileSrcTauri(filePath: string, protocol = 'asset'): string {
  return convertFileSrc(filePath, protocol);
}

/** Subscribes to a Tauri event emitted from Rust. */
export async function listenTauri(
  event: string,
  handler: (event: { payload: unknown }) => void
): Promise<() => void> {
  return listen(event, handler);
}
