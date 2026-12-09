/**
 * Hub configuration for the mobile shell (design:
 * `docs/capacitor-mobile.md`, "Qué necesita el shell móvil", point 5).
 *
 * The hub URL lives in the Capacitor Preferences store — native
 * key/value storage, not the web `localStorage` — under
 * `HUB_URL_PREFERENCE_KEY`. Its mere presence is the mode switch:
 * configured → the `CapacitorAdapter` opens against the hub (the
 * `HubAdapter`); absent → the app runs 100% locally on the device.
 * The pairing token is NOT kept here: it stays where every hub client
 * keeps it, `localStorage` under `HUB_TOKEN_STORAGE_KEY`
 * (`hubAdapter.ts`), so the pairing screen and the adapter agree.
 *
 * Everything in this module takes the plugin bridge as a parameter so
 * tests drive it with fakes; the Settings section and the adapter pass
 * the production `capacitorPlugins`.
 */

import type { CapacitorPlugins } from './capacitorPlugins.ts';
import { HUB_TOKEN_STORAGE_KEY } from './hubAdapter.ts';

/** Preferences key holding the configured hub base URL (or nothing). */
export const HUB_URL_PREFERENCE_KEY = 'crossedarts_hub_url';

/** The resolved hub configuration: a base URL, or null for local mode. */
export interface HubConfig {
  hubUrl: string | null;
}

/**
 * Normalizes a user-typed hub address to a base URL, or returns null
 * when it cannot be one. Accepts the forms the desktop app shows and a
 * user plausibly types: `192.168.1.20:18731`, `http://192.168.1.20:18731`,
 * the same with a trailing slash or a stray path. The result is always
 * the bare origin (`scheme://host:port`): the hub API lives at its
 * root, so any path the user pasted is dropped on purpose.
 */
export function normalizeHubUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `http://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname) return null;
  return `${url.protocol}//${url.host}`;
}

/** Reads the hub configuration from Preferences. */
export async function loadHubConfig(plugins: CapacitorPlugins): Promise<HubConfig> {
  const raw = await plugins.prefGet(HUB_URL_PREFERENCE_KEY);
  if (!raw) return { hubUrl: null };
  // A stored value that no longer parses is treated as "no hub":
  // the app must always be able to boot locally.
  return { hubUrl: normalizeHubUrl(raw) };
}

/** Persists the hub URL (already normalized) in Preferences. */
export async function saveHubUrl(plugins: CapacitorPlugins, hubUrl: string): Promise<void> {
  await plugins.prefSet(HUB_URL_PREFERENCE_KEY, hubUrl);
}

/** Removes the hub URL from Preferences (back to local mode). */
export async function clearHubConfig(plugins: CapacitorPlugins): Promise<void> {
  await plugins.prefRemove(HUB_URL_PREFERENCE_KEY);
}

/** What a status probe of the hub reports. */
export interface HubStatusProbe {
  /** The hub answered at all (any HTTP response, even an error). */
  reachable: boolean;
  /** The stored token is accepted by this hub. */
  paired: boolean;
  /** Server database revision when the hub answered with one. */
  revision: number | null;
}

/**
 * Probes `GET /api/status` on a hub, the same endpoint the
 * `HubAdapter` opens with. A network-level failure (no route, refused,
 * timeout) is `reachable: false`, never a throw: the Settings section
 * shows "hub not reachable" instead of failing. Without a token the
 * hub answers 401, which still proves reachability.
 */
export async function fetchHubStatus(
  baseUrl: string,
  token: string | null,
  fetchFn: typeof fetch = globalThis.fetch
): Promise<HubStatusProbe> {
  let res: Response;
  try {
    res = await fetchFn(`${baseUrl}/api/status`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
  } catch {
    return { reachable: false, paired: false, revision: null };
  }
  if (res.status === 401) return { reachable: true, paired: false, revision: null };
  if (!res.ok) return { reachable: true, paired: false, revision: null };
  try {
    const body = (await res.json()) as { revision?: unknown; paired?: unknown };
    return {
      reachable: true,
      paired: body.paired === true,
      revision: typeof body.revision === 'number' ? body.revision : null
    };
  } catch {
    return { reachable: true, paired: false, revision: null };
  }
}

/** Reads the stored hub pairing token (localStorage, as every hub client). */
export function readHubToken(
  storage: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined'
    ? localStorage
    : null
): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(HUB_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Removes the stored hub pairing token (used when disconnecting). */
export function clearHubToken(
  storage: Pick<Storage, 'removeItem'> | null = typeof localStorage !== 'undefined'
    ? localStorage
    : null
): void {
  if (!storage) return;
  try {
    storage.removeItem(HUB_TOKEN_STORAGE_KEY);
  } catch {
    // Storage unavailable: the token dies with the WebView data anyway.
  }
}
