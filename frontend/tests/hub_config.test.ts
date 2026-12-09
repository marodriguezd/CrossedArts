/**
 * Tests for the mobile hub configuration (`src/platform/hubConfig.ts`):
 * URL normalization (the forms a user plausibly types), the
 * Preferences-backed config round-trip, the `/api/status` probe
 * semantics (a network failure is "not reachable", never a throw),
 * and the token helpers.
 *
 * The plugin bridge is an in-memory fake; the probe runs against a
 * fake `fetch`. No native runtime is involved.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import type { CapacitorPlugins } from '../src/platform/capacitorPlugins.ts';
import {
  HUB_URL_PREFERENCE_KEY,
  clearHubConfig,
  clearHubToken,
  fetchHubStatus,
  loadHubConfig,
  normalizeHubUrl,
  readHubToken,
  saveHubUrl
} from '../src/platform/hubConfig.ts';
import { HUB_TOKEN_STORAGE_KEY } from '../src/platform/hubAdapter.ts';

/** Minimal plugin fake: only Preferences is exercised by hubConfig. */
function fakePlugins(): { plugins: CapacitorPlugins; prefs: Map<string, string> } {
  const prefs = new Map<string, string>();
  const plugins: CapacitorPlugins = {
    isNativePlatform: () => true,
    convertFileSrc: (uri) => uri,
    fsReaddir: async () => [],
    fsReadFile: async () => new Uint8Array(),
    fsWriteFile: async () => undefined,
    fsMkdir: async () => undefined,
    fsGetUri: async () => '',
    prefGet: async (key) => prefs.get(key) ?? null,
    prefSet: async (key, value) => {
      prefs.set(key, value);
    },
    prefRemove: async (key) => {
      prefs.delete(key);
    },
    networkConnected: async () => true
  };
  return { plugins, prefs };
}

test('hub config: normalizeHubUrl accepts the forms the desktop app shows', () => {
  assert.equal(normalizeHubUrl('192.168.1.20:18731'), 'http://192.168.1.20:18731');
  assert.equal(normalizeHubUrl('http://192.168.1.20:18731'), 'http://192.168.1.20:18731');
  assert.equal(normalizeHubUrl('  http://192.168.1.20:18731/  '), 'http://192.168.1.20:18731');
  assert.equal(normalizeHubUrl('https://pc-home:18731'), 'https://pc-home:18731');
  // A pasted path is dropped: the hub API lives at the root.
  assert.equal(normalizeHubUrl('http://192.168.1.20:18731/index.html'), 'http://192.168.1.20:18731');
});

test('hub config: normalizeHubUrl rejects what cannot be a hub address', () => {
  assert.equal(normalizeHubUrl(''), null);
  assert.equal(normalizeHubUrl('   '), null);
  assert.equal(normalizeHubUrl('ftp://192.168.1.20:18731'), null);
  assert.equal(normalizeHubUrl('http://'), null);
});

test('hub config: the URL round-trips through Preferences and clears', async () => {
  const { plugins, prefs } = fakePlugins();
  assert.deepEqual(await loadHubConfig(plugins), { hubUrl: null });

  await saveHubUrl(plugins, 'http://192.168.1.20:18731');
  assert.equal(prefs.get(HUB_URL_PREFERENCE_KEY), 'http://192.168.1.20:18731');
  assert.deepEqual(await loadHubConfig(plugins), { hubUrl: 'http://192.168.1.20:18731' });

  await clearHubConfig(plugins);
  assert.deepEqual(await loadHubConfig(plugins), { hubUrl: null });

  // A stored value that no longer parses means local mode, never a crash.
  prefs.set(HUB_URL_PREFERENCE_KEY, 'http://');
  assert.deepEqual(await loadHubConfig(plugins), { hubUrl: null });
});

function statusFetch(status: number, body?: unknown, throws = false): typeof fetch {
  return (async () => {
    if (throws) throw new Error('network unreachable');
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body
    } as Response;
  }) as unknown as typeof fetch;
}

test('hub config: the status probe separates reachable, paired and down', async () => {
  const base = 'http://192.168.1.20:18731';
  assert.deepEqual(
    await fetchHubStatus(base, 'tok', statusFetch(200, { revision: 7, paired: true })),
    { reachable: true, paired: true, revision: 7 }
  );
  // No token stored: the hub answers 401, which still proves it is there.
  assert.deepEqual(await fetchHubStatus(base, null, statusFetch(401)), {
    reachable: true,
    paired: false,
    revision: null
  });
  // A token the hub no longer accepts is also a 401: reachable, unpaired.
  assert.deepEqual(await fetchHubStatus(base, 'stale', statusFetch(401)), {
    reachable: true,
    paired: false,
    revision: null
  });
  // A network-level failure is a probe result, not an exception.
  assert.deepEqual(await fetchHubStatus(base, 'tok', statusFetch(0, undefined, true)), {
    reachable: false,
    paired: false,
    revision: null
  });
});

test('hub config: token helpers read and clear the shared token key', () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    }
  };
  assert.equal(readHubToken(storage), null);
  map.set(HUB_TOKEN_STORAGE_KEY, 'tok-1');
  assert.equal(readHubToken(storage), 'tok-1');
  clearHubToken(storage);
  assert.equal(readHubToken(storage), null);
});
