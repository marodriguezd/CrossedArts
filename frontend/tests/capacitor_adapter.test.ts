/**
 * Tests for the CapacitorAdapter (`src/platform/capacitorAdapter.ts`)
 * against fake plugins (in-memory filesystem / preferences), a stub
 * local adapter and a stub hub delegate — plus one wiring test with
 * the real `HubAdapter` against a fake hub server, proving the
 * configured base URL is what the hub client actually talks to.
 *
 * What this pins down: mode resolution at `openDatabase()` (no hub
 * configured → local delegate; a configured URL → hub delegate built
 * for exactly that URL), the native file surface (the pick mounts the
 * app media folder, listings are recursive, reads/writes are bytes),
 * lesson media through the shared tiered matcher with WebView URLs,
 * pairing against the configured origin, and disconnect forgetting
 * URL + mode.
 *
 * What it does NOT prove: the real Capacitor plugins or a real device
 * (there is no native runtime in this environment). If the plugin
 * shapes ever drift, the fakes in `capacitorPlugins.ts` go stale with
 * them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import initSqlJs from 'sql.js';
import type { SqlJsStatic } from 'sql.js';

import { SCHEMA_SQL, KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL } from '../src/db/schema.ts';
import {
  CapacitorAdapter,
  CAPACITOR_MEDIA_FOLDER
} from '../src/platform/capacitorAdapter.ts';
import type {
  CapacitorDirectory,
  CapacitorPlugins
} from '../src/platform/capacitorPlugins.ts';
import { HubAdapter, type HubTokenStorage } from '../src/platform/hubAdapter.ts';
import { HUB_URL_PREFERENCE_KEY } from '../src/platform/hubConfig.ts';
import type {
  DatabaseHandle,
  PlatformAdapter,
  StorageStatusReport
} from '../src/platform/platformAdapter.ts';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

class FakePlugins implements CapacitorPlugins {
  readonly files = new Map<string, Uint8Array>();
  readonly dirs = new Set<string>();
  readonly prefs = new Map<string, string>();
  readonly mkdirCalls: string[] = [];
  connected = true;

  isNativePlatform(): boolean {
    return true;
  }

  convertFileSrc(uri: string): string {
    return `webview(${uri})`;
  }

  async fsReaddir(_dir: CapacitorDirectory, path: string) {
    const prefix = path ? `${path}/` : '';
    const seen = new Map<string, 'file' | 'directory'>();
    const consider = (full: string, kind: 'file' | 'directory') => {
      if (!full.startsWith(prefix)) return;
      const rest = full.slice(prefix.length);
      if (!rest) return;
      const head = rest.split('/')[0];
      const isDir = rest.includes('/') || kind === 'directory';
      seen.set(head, isDir ? 'directory' : 'file');
    };
    for (const dir of this.dirs) consider(dir, 'directory');
    for (const file of this.files.keys()) consider(file, 'file');
    return [...seen.entries()].map(([name, kind]) => ({ name, kind }));
  }

  async fsReadFile(_dir: CapacitorDirectory, path: string): Promise<Uint8Array> {
    const bytes = this.files.get(path);
    if (!bytes) throw new Error(`fake fs: no file at ${path}`);
    return bytes.slice();
  }

  async fsWriteFile(_dir: CapacitorDirectory, path: string, bytes: Uint8Array): Promise<void> {
    this.files.set(path, bytes.slice());
    const parts = path.split('/').slice(0, -1);
    let current = '';
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      this.dirs.add(current);
    }
  }

  async fsMkdir(_dir: CapacitorDirectory, path: string): Promise<void> {
    this.mkdirCalls.push(path);
    const parts = path.split('/');
    let current = '';
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      this.dirs.add(current);
    }
  }

  async fsGetUri(_dir: CapacitorDirectory, path: string): Promise<string> {
    return `file:///documents/${path}`;
  }

  async prefGet(key: string): Promise<string | null> {
    return this.prefs.get(key) ?? null;
  }

  async prefSet(key: string, value: string): Promise<void> {
    this.prefs.set(key, value);
  }

  async prefRemove(key: string): Promise<void> {
    this.prefs.delete(key);
  }

  async networkConnected(): Promise<boolean> {
    return this.connected;
  }

  seedFile(path: string, bytes: Uint8Array): void {
    void this.fsWriteFile('documents', path, bytes);
  }
}

interface StubAdapter {
  adapter: PlatformAdapter;
  calls: { open: number; persist: number };
  setReady(ready: boolean): void;
}

function stubAdapter(
  kind: 'web' | 'tauri' | 'capacitor',
  lessonRow?: { id: string; title: string; mediaUrl: string | null }
): StubAdapter {
  const calls = { open: 0, persist: 0 };
  let ready = false;
  const exportBytes = new Uint8Array([83, 81, 76]);
  const handle: DatabaseHandle = {
    exec: (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM lesson')) {
        if (!lessonRow || params?.[0] !== lessonRow.id) return [];
        return [
          {
            columns: ['id', 'title', 'media_url'],
            values: [[lessonRow.id, lessonRow.title, lessonRow.mediaUrl]]
          }
        ];
      }
      return [];
    },
    run: () => undefined,
    getRowsModified: () => 0,
    export: () => exportBytes
  };
  const report = (): StorageStatusReport => ({
    state: ready ? 'ready' : 'loading',
    hasIndexedDB: true,
    isPersistentGranted: true,
    lastPersistedTimestamp: null,
    lastError: null,
    databaseSizeBytes: exportBytes.byteLength,
    hasUnsavedStaleEdit: false
  });
  const adapter: PlatformAdapter = {
    kind,
    openDatabase: async () => {
      calls.open += 1;
      ready = true;
    },
    getInitState: () => (ready ? 'ready' : 'idle'),
    getInitFailure: () => null,
    setLanguage: () => undefined,
    getDatabase: () => handle,
    ensureInitialized: async () => handle,
    ensureFresh: async () => undefined,
    persist: async () => {
      calls.persist += 1;
    },
    exportDatabase: () => exportBytes,
    importDatabase: async () => undefined,
    getRevision: () => 3,
    getDataRevision: () => 4,
    onExternalChange: () => () => undefined,
    subscribeStorage: (listener) => {
      listener(report());
      return () => undefined;
    },
    getStorageReport: report,
    getStorageEstimate: async () => ({ usage: 3 }),
    requestPersistentStorage: async () => true,
    resetDemo: async () => undefined,
    loadDemoPreset: async () => undefined,
    resetClean: async () => undefined,
    exportPersistedRecovery: async () => 'stub-recovery.sqlite',
    getDatabaseForRecovery: () => handle,
    supportsDirectoryPick: () => true,
    pickDirectory: async () => {
      throw new Error('stub pick');
    },
    listDirectory: async () => {
      throw new Error('stub list');
    },
    readFile: async () => {
      throw new Error('stub read');
    },
    writeFile: async () => undefined,
    mediaUrl: async () => {
      throw new Error('stub media');
    },
    revokeMediaUrl: () => undefined,
    revokeAllMediaUrls: () => undefined,
    getMountedDirectoryName: () => null,
    getHubLanUrl: async () => null
  };
  return {
    adapter,
    calls,
    setReady: (value: boolean) => {
      ready = value;
    }
  };
}

// ---------------------------------------------------------------------------
// Mode resolution and delegation
// ---------------------------------------------------------------------------

test('capacitor adapter: kind is capacitor, no hub LAN URL, mode unresolved before open', async () => {
  const plugins = new FakePlugins();
  const local = stubAdapter('web');
  const adapter = new CapacitorAdapter({ plugins, local: local.adapter });

  assert.equal(adapter.kind, 'capacitor');
  assert.equal(await adapter.getHubLanUrl(), null);
  assert.equal(adapter.getMode(), null);
  assert.equal(adapter.getHubUrl(), null);
});

test('capacitor adapter: without a configured hub, open delegates to the local adapter', async () => {
  const plugins = new FakePlugins();
  const local = stubAdapter('web');
  const adapter = new CapacitorAdapter({ plugins, local: local.adapter });

  await adapter.openDatabase();
  assert.equal(local.calls.open, 1);
  assert.equal(adapter.getMode(), 'local');
  assert.equal(adapter.getHubUrl(), null);

  await adapter.persist();
  assert.equal(local.calls.persist, 1);
  assert.equal(adapter.getRevision(), 3);
  assert.equal(adapter.getDataRevision(), 4);
  assert.equal(adapter.supportsDirectoryPick(), true);
});

test('capacitor adapter: a configured hub URL routes the database to the hub delegate', async () => {
  const plugins = new FakePlugins();
  plugins.prefs.set(HUB_URL_PREFERENCE_KEY, 'http://192.168.1.10:18731');
  const local = stubAdapter('web');
  const hub = stubAdapter('web');
  let hubBaseUrl: string | null = null;
  const adapter = new CapacitorAdapter({
    plugins,
    local: local.adapter,
    createHub: (baseUrl) => {
      hubBaseUrl = baseUrl;
      return hub.adapter;
    }
  });

  await adapter.openDatabase();
  assert.equal(hubBaseUrl, 'http://192.168.1.10:18731');
  assert.equal(hub.calls.open, 1);
  assert.equal(local.calls.open, 0);
  assert.equal(adapter.getMode(), 'hub');
  assert.equal(adapter.getHubUrl(), 'http://192.168.1.10:18731');

  await adapter.persist();
  assert.equal(hub.calls.persist, 1);
  assert.equal(local.calls.persist, 0);

  // Hub mode has no local folder or media: the hub delegate answers.
  assert.equal(adapter.supportsDirectoryPick(), false);
  await assert.rejects(adapter.mediaUrl({ lessonId: 'l1' }), /stub media/);
  await assert.rejects(adapter.pickDirectory(), /stub pick/);
  assert.equal(adapter.getMountedDirectoryName(), null);
});

// ---------------------------------------------------------------------------
// Local files and media
// ---------------------------------------------------------------------------

test('capacitor adapter: the pick mounts the media folder and listing is recursive', async () => {
  const plugins = new FakePlugins();
  plugins.seedFile('CrossedArts/01-numpy-vectors.mp4', new Uint8Array([1, 2, 3]));
  plugins.seedFile('CrossedArts/notes/readme.txt', new Uint8Array([4, 5]));
  const local = stubAdapter('web');
  const adapter = new CapacitorAdapter({ plugins, local: local.adapter });
  await adapter.openDatabase();

  const ref = await adapter.pickDirectory();
  assert.deepEqual(ref, {
    kind: 'path',
    name: CAPACITOR_MEDIA_FOLDER,
    path: CAPACITOR_MEDIA_FOLDER
  });
  assert.ok(plugins.mkdirCalls.includes(CAPACITOR_MEDIA_FOLDER));
  assert.equal(adapter.getMountedDirectoryName(), CAPACITOR_MEDIA_FOLDER);

  const entries = await adapter.listDirectory(ref!);
  const byPath = new Map(entries.map((entry) => [entry.relativePath, entry.kind]));
  assert.equal(byPath.get('01-numpy-vectors.mp4'), 'file');
  assert.equal(byPath.get('notes'), 'directory');
  assert.equal(byPath.get('notes/readme.txt'), 'file');

  const bytes = await adapter.readFile({
    name: '01-numpy-vectors.mp4',
    relativePath: '01-numpy-vectors.mp4',
    kind: 'file'
  });
  assert.deepEqual([...bytes], [1, 2, 3]);

  // A path escaping the mounted folder is refused before any plugin call.
  await assert.rejects(
    adapter.readFile({ name: 'x', relativePath: '../escape.mp4', kind: 'file' }),
    /escapes the mounted directory/
  );
});

test('capacitor adapter: media URLs are WebView URLs over the mounted folder', async () => {
  const plugins = new FakePlugins();
  plugins.seedFile('CrossedArts/01-numpy-vectors.mp4', new Uint8Array([9]));
  const local = stubAdapter('web', {
    id: 'l1',
    title: 'Numpy vectors',
    mediaUrl: 'media/01-numpy-vectors.mp4'
  });
  const adapter = new CapacitorAdapter({ plugins, local: local.adapter });
  await adapter.openDatabase();
  await adapter.pickDirectory();

  const byPath = await adapter.mediaUrl({ path: '01-numpy-vectors.mp4' });
  assert.equal(byPath, 'webview(file:///documents/CrossedArts/01-numpy-vectors.mp4)');

  // The lesson's media_url filename matches the file by exact name.
  const byLesson = await adapter.mediaUrl({ lessonId: 'l1' });
  assert.equal(byLesson, byPath);

  adapter.revokeMediaUrl(byPath);
  adapter.revokeAllMediaUrls();

  await assert.rejects(adapter.mediaUrl({ path: 'missing.mp4' }), /No file at/);
  await assert.rejects(adapter.mediaUrl({ lessonId: 'unknown' }), /No playable local file/);
});

test('capacitor adapter: writeFile and the recovery export land in Documents', async () => {
  const plugins = new FakePlugins();
  const local = stubAdapter('web');
  const adapter = new CapacitorAdapter({ plugins, local: local.adapter });

  await adapter.writeFile('backup.json', new Uint8Array([7, 7]));
  assert.deepEqual([...plugins.files.get('backup.json')!], [7, 7]);

  // Not ready yet: no recovery file, and null says so.
  assert.equal(await adapter.exportPersistedRecovery(), null);

  await adapter.openDatabase();
  const name = await adapter.exportPersistedRecovery();
  assert.ok(name !== null && name.startsWith('crossedarts-recovery-'));
  assert.deepEqual([...plugins.files.get(name)!], [83, 81, 76]);
});

// ---------------------------------------------------------------------------
// Pairing and disconnect
// ---------------------------------------------------------------------------

test('capacitor adapter: pairWithHub pairs against the configured URL only', async () => {
  const plugins = new FakePlugins();
  plugins.prefs.set(HUB_URL_PREFERENCE_KEY, 'http://192.168.1.10:18731');
  const local = stubAdapter('web');
  const adapter = new CapacitorAdapter({ plugins, local: local.adapter });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'http://192.168.1.10:18731');
    assert.equal(url.pathname, '/api/pair');
    const parsed = JSON.parse(String(init?.body)) as { code: string };
    if (parsed.code !== '123456') {
      return { ok: false, status: 401, json: async () => ({ error: 'bad-code' }) } as Response;
    }
    return { ok: true, status: 200, json: async () => ({ token: 'tok-1' }) } as Response;
  }) as typeof fetch;
  try {
    await assert.rejects(adapter.pairWithHub('000000'), /did not accept/);
    await adapter.pairWithHub('123456');
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Without a configured hub there is nothing to pair with.
  const noHub = new CapacitorAdapter({ plugins: new FakePlugins(), local: local.adapter });
  await assert.rejects(noHub.pairWithHub('123456'), /No hub is configured/);
});

test('capacitor adapter: disconnectHub forgets the URL and resets the mode', async () => {
  const plugins = new FakePlugins();
  plugins.prefs.set(HUB_URL_PREFERENCE_KEY, 'http://192.168.1.10:18731');
  const local = stubAdapter('web');
  const hub = stubAdapter('web');
  const adapter = new CapacitorAdapter({
    plugins,
    local: local.adapter,
    createHub: () => hub.adapter
  });
  await adapter.openDatabase();
  assert.equal(adapter.getMode(), 'hub');

  await adapter.disconnectHub();
  assert.equal(plugins.prefs.has(HUB_URL_PREFERENCE_KEY), false);
  assert.equal(adapter.getMode(), null);
  assert.equal(adapter.getHubUrl(), null);
});

// ---------------------------------------------------------------------------
// Wiring with the real HubAdapter
// ---------------------------------------------------------------------------

const FRESH_SQL = [
  SCHEMA_SQL,
  KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL,
  'CREATE INDEX IF NOT EXISTS idx_flashcard_lesson ON flashcard(lesson_id);'
].join('\n');

test('capacitor adapter: hub mode round-trips through the real HubAdapter', async () => {
  const SQL: SqlJsStatic = await initSqlJs();
  const fresh = new SQL.Database();
  fresh.run(FRESH_SQL);
  let serverBytes = fresh.export();
  fresh.close();
  let revision = 0;

  const tokenStorageMap = new Map<string, string>([['crossedarts_hub_token', 'tok-1']]);
  const tokenStorage: HubTokenStorage = {
    getItem: (key) => tokenStorageMap.get(key) ?? null,
    setItem: (key, value) => {
      tokenStorageMap.set(key, value);
    },
    removeItem: (key) => {
      tokenStorageMap.delete(key);
    }
  };

  const fetchFn = (async (input: string, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const authorized = headers.get('Authorization') === 'Bearer tok-1';
    const json = (status: number, body: unknown) =>
      ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
        arrayBuffer: async () => {
          throw new Error('no bytes in a JSON response');
        }
      }) as Response;
    if (url.pathname === '/api/status' && method === 'GET') {
      return json(200, { revision, paired: authorized });
    }
    if (url.pathname === '/api/revision' && method === 'GET') {
      if (!authorized) return json(401, { error: 'unauthorized' });
      return json(200, { revision });
    }
    if (url.pathname === '/api/database' && method === 'GET') {
      if (!authorized) return json(401, { error: 'unauthorized' });
      const copy = serverBytes.slice();
      return {
        ok: true,
        status: 200,
        json: async () => {
          throw new Error('no JSON in a bytes response');
        },
        arrayBuffer: async () => copy.buffer as ArrayBuffer
      } as Response;
    }
    if (url.pathname === '/api/database' && method === 'POST') {
      if (!authorized) return json(401, { error: 'unauthorized' });
      if (Number(headers.get('X-Hub-Base-Revision')) !== revision) {
        return json(409, { revision });
      }
      serverBytes = (init?.body as Uint8Array).slice();
      revision += 1;
      return json(200, { revision });
    }
    return json(404, { error: 'not-found' });
  }) as unknown as typeof fetch;

  const plugins = new FakePlugins();
  plugins.prefs.set(HUB_URL_PREFERENCE_KEY, 'http://192.168.1.10:18731');
  const local = stubAdapter('web');
  const adapter = new CapacitorAdapter({
    plugins,
    local: local.adapter,
    createHub: (baseUrl) =>
      new HubAdapter({ baseUrl, fetchFn, storage: tokenStorage })
  });

  await adapter.openDatabase();
  assert.equal(adapter.getMode(), 'hub');
  assert.equal(adapter.getInitState(), 'ready');
  assert.equal(local.calls.open, 0);

  adapter.getDatabase().run('INSERT INTO concept (id, name) VALUES (?, ?)', ['cap-probe', 'Cap']);
  await adapter.persist();
  assert.equal(revision, 1);
  assert.equal(adapter.getRevision(), 1);
});
