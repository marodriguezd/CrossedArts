// El camino por defecto del cliente hub — SIN fetchFn inyectado — contra
// un `fetch` global que imita al navegador real. Chrome y WebKit lanzan
// «Failed to execute 'fetch' on 'Window': Illegal invocation» cuando el
// fetch nativo se invoca con un receptor que no es la ventana, y los
// tests de contrato del hub siempre inyectan su propio fetch, así que
// ese camino (el de producción: `new HubAdapter({ baseUrl })`) no lo
// ejercía nadie. Es el defecto A3 de la sesión de dispositivos 1.0.2: el
// emparejamiento moría en la primera petición en navegadores reales.
import test from 'node:test';
import assert from 'node:assert/strict';

import initSqlJs from 'sql.js';

import { SCHEMA_SQL, KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL } from '../src/db/schema.ts';
import { HubAdapter, pairHub, type HubTokenStorage } from '../src/platform/hubAdapter.ts';
import { fetchHubStatus } from '../src/platform/hubConfig.ts';

const FRESH_SQL = [
  SCHEMA_SQL,
  KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL,
  'CREATE INDEX IF NOT EXISTS idx_flashcard_lesson ON flashcard(lesson_id);'
].join('\n');

const TOKEN = 'tok-1';
const CODE = '123456';
const BASE = 'http://192.168.1.10:18731';

function memoryStorage(): HubTokenStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    }
  };
}

interface FakeResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

function jsonResponse(status: number, body: unknown): FakeResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    arrayBuffer: async () => {
      throw new Error('no bytes in a JSON response');
    }
  };
}

function bytesResponse(status: number, bytes: Uint8Array): FakeResponse {
  const copy = bytes.slice();
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      throw new Error('no JSON in a bytes response');
    },
    arrayBuffer: async () => copy.buffer as ArrayBuffer
  };
}

type FetchHandler = (input: string, init?: RequestInit) => Promise<FakeResponse>;

// El fetch nativo del navegador, en doble: solo acepta ser invocado con
// el objeto global como receptor (`window.fetch(...)` o una función ya
// enlazada a él); cualquier otra llamada — la función guardada en una
// variable, o como método de otro objeto — lanza Illegal invocation,
// igual que Chrome.
function browserLikeFetch(handler: FetchHandler): typeof fetch {
  const strict = function (this: unknown, input: unknown, init?: unknown): Promise<FakeResponse> {
    if (this !== globalThis) {
      throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
    }
    return handler(String(input), init as RequestInit | undefined);
  };
  return strict as unknown as typeof fetch;
}

async function withGlobalFetch<T>(fetchFn: typeof fetch, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = fetchFn;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

// Un hub falso mínimo detrás del fetch estricto: emparejamiento, estado,
// revisión y la base entera, con la revisión avanzando en cada POST.
function fakeHub(seedBytes: Uint8Array): { handler: FetchHandler; revision: () => number } {
  let serverBytes = seedBytes.slice();
  let revision = 0;
  const handler: FetchHandler = async (input, init) => {
    const url = new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const authorized = headers.get('Authorization') === `Bearer ${TOKEN}`;
    if (url.pathname === '/api/pair' && method === 'POST') {
      const parsed = JSON.parse(String(init?.body)) as { code: string };
      if (parsed.code !== CODE) return jsonResponse(401, { error: 'bad-code' });
      return jsonResponse(200, { token: TOKEN });
    }
    if (url.pathname === '/api/status' && method === 'GET') {
      return jsonResponse(200, { app: 'crossedarts', version: '1.0.2', revision, paired: authorized });
    }
    if (!authorized) return jsonResponse(401, { error: 'unauthorized' });
    if (url.pathname === '/api/revision' && method === 'GET') {
      return jsonResponse(200, { revision });
    }
    if (url.pathname === '/api/database' && method === 'GET') {
      return bytesResponse(200, serverBytes);
    }
    if (url.pathname === '/api/database' && method === 'POST') {
      const base = Number(headers.get('X-Hub-Base-Revision'));
      if (base !== revision) {
        return jsonResponse(409, { error: 'revision-conflict', revision });
      }
      const body = init?.body as Uint8Array;
      serverBytes = (body instanceof Uint8Array ? body : new Uint8Array()).slice();
      revision += 1;
      return jsonResponse(200, { revision });
    }
    return jsonResponse(404, { error: 'not-found' });
  };
  return { handler, revision: () => revision };
}

test('hub fetch binding: pairHub pairs through the default (uninjected) fetch', async () => {
  const SQL = await initSqlJs();
  const fresh = new SQL.Database();
  fresh.run(FRESH_SQL);
  const hub = fakeHub(fresh.export());
  fresh.close();
  const storage = memoryStorage();

  const token = await withGlobalFetch(browserLikeFetch(hub.handler), () => pairHub(CODE, { baseUrl: BASE, storage }));

  assert.equal(token, TOKEN);
  assert.equal(storage.getItem('crossedarts_hub_token'), TOKEN);
});

test('hub fetch binding: HubAdapter opens and persists through the default (uninjected) fetch', async () => {
  const SQL = await initSqlJs();
  const fresh = new SQL.Database();
  fresh.run(FRESH_SQL);
  const hub = fakeHub(fresh.export());
  fresh.close();
  const storage = memoryStorage();
  storage.setItem('crossedarts_hub_token', TOKEN);

  await withGlobalFetch(browserLikeFetch(hub.handler), async () => {
    const adapter = new HubAdapter({ baseUrl: BASE, storage });
    await adapter.openDatabase();
    assert.equal(adapter.getInitState(), 'ready');
    const db = adapter.getDatabase();
    db.run('INSERT INTO concept (id, name) VALUES (?, ?)', ['hub-default-fetch', 'Default fetch']);
    await adapter.persist();
    assert.equal(adapter.getRevision(), 1);
  });

  assert.equal(hub.revision(), 1);
});

test('hub fetch binding: fetchHubStatus probes through the default (uninjected) fetch', async () => {
  const SQL = await initSqlJs();
  const fresh = new SQL.Database();
  fresh.run(FRESH_SQL);
  const hub = fakeHub(fresh.export());
  fresh.close();

  const probe = await withGlobalFetch(browserLikeFetch(hub.handler), () => fetchHubStatus(BASE, TOKEN));

  assert.deepEqual(probe, { reachable: true, paired: true, revision: 0 });
});
