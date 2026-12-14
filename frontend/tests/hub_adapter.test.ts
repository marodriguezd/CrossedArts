// HubAdapter contract: open/persist round-trips whole-database bytes
// with the server, a 409 becomes `StaleWriteError` carrying the server revision, and a missing/invalid token fails open with the `hub-pairing` code until `pairHub()` stores a token. Media resolves against the hub's own listing (`GET /api/media`) into streaming URLs.
import test from 'node:test';
import assert from 'node:assert/strict';

import initSqlJs from 'sql.js';
import type { Database, SqlJsStatic } from 'sql.js';

import { SCHEMA_SQL, KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL } from '../src/db/schema.ts';
import {
  HubAdapter,
  pairHub,
  type HubTokenStorage
} from '../src/platform/hubAdapter.ts';
import {
  DatabaseInitializationError,
  StaleWriteError
} from '../src/platform/platformAdapter.ts';

const FRESH_SQL = [
  SCHEMA_SQL,
  KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL,
  'CREATE INDEX IF NOT EXISTS idx_flashcard_lesson ON flashcard(lesson_id);'
].join('\n');

const TOKEN = 'tok-1';
const CODE = '123456';

// La carpeta de medios del «PC» falso: un directorio, dos vídeos
// emparejables y un archivo no reproducible (la rama {path} lo resuelve
// igual; el emparejamiento de lecciones lo filtra por formato).
const MEDIA_FILES = [
  { name: 'Curso Python', relativePath: 'Curso Python', kind: 'directory' },
  { name: '01 Introducción.mp4', relativePath: 'Curso Python/01 Introducción.mp4', kind: 'file' },
  { name: '02 Variables.mp4', relativePath: 'Curso Python/02 Variables.mp4', kind: 'file' },
  { name: 'notas.txt', relativePath: 'Curso Python/notas.txt', kind: 'file' }
];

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

interface HubHarness {
  adapter: HubAdapter;
  storage: HubTokenStorage;
  serverBytes: () => Uint8Array;
  serverRevision: () => number;
  fetchFn: typeof fetch;
}

async function createHarness(SQL: SqlJsStatic, withToken: boolean, seedBytes?: Uint8Array): Promise<HubHarness> {
  const fresh = new SQL.Database();
  fresh.run(FRESH_SQL);
  let serverBytes = seedBytes ? seedBytes.slice() : fresh.export();
  fresh.close();
  let revision = 0;
  const storage = memoryStorage();
  if (withToken) storage.setItem('crossedarts_hub_token', TOKEN);

  const fetchFn = (async (input: string, init?: RequestInit): Promise<FakeResponse> => {
    const url = new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const authorized = headers.get('Authorization') === `Bearer ${TOKEN}`;
    const body = init?.body as Uint8Array | string | undefined;

    if (url.pathname === '/api/status' && method === 'GET') {
      return jsonResponse(200, {
        app: 'crossedarts',
        version: '1.0.1',
        revision,
        paired: authorized
      });
    }
    if (url.pathname === '/api/pair' && method === 'POST') {
      const parsed = JSON.parse(String(body)) as { code: string };
      if (parsed.code !== CODE) return jsonResponse(401, { error: 'bad-code' });
      return jsonResponse(200, { token: TOKEN });
    }
    if (url.pathname === '/api/revision' && method === 'GET') {
      if (!authorized) return jsonResponse(401, { error: 'unauthorized' });
      return jsonResponse(200, { revision });
    }
    if (url.pathname === '/api/media' && method === 'GET') {
      if (!authorized) return jsonResponse(401, { error: 'unauthorized' });
      return jsonResponse(200, { rootName: 'Cursos', files: MEDIA_FILES });
    }
    if (url.pathname === '/api/database' && method === 'GET') {
      if (!authorized) return jsonResponse(401, { error: 'unauthorized' });
      return bytesResponse(200, serverBytes);
    }
    if (url.pathname === '/api/database' && method === 'POST') {
      if (!authorized) return jsonResponse(401, { error: 'unauthorized' });
      const base = Number(headers.get('X-Hub-Base-Revision'));
      if (base !== revision) {
        return jsonResponse(409, { error: 'revision-conflict', revision });
      }
      const bytes = body instanceof Uint8Array ? body : new Uint8Array(Buffer.from(String(body)));
      if (String.fromCharCode(...bytes.slice(0, 16)) !== 'SQLite format 3\0') {
        return jsonResponse(400, { error: 'bad-header' });
      }
      serverBytes = bytes.slice();
      revision += 1;
      return jsonResponse(200, { revision });
    }
    return jsonResponse(404, { error: 'not-found' });
  }) as unknown as typeof fetch;

  const adapter = new HubAdapter({
    fetchFn,
    baseUrl: 'http://192.168.1.10:18731',
    storage
  });
  return {
    adapter,
    storage,
    serverBytes: () => serverBytes,
    serverRevision: () => revision,
    fetchFn
  };
}

async function countLessons(SQL: SqlJsStatic, bytes: Uint8Array): Promise<number> {
  const db: Database = new SQL.Database(bytes);
  try {
    const res = db.exec('SELECT COUNT(*) FROM lesson');
    return Number(res[0].values[0][0]);
  } finally {
    db.close();
  }
}

test('hub adapter: open + persist round-trips whole-database bytes with the server', async () => {
  const SQL = await initSqlJs();
  const h = await createHarness(SQL, true);
  await h.adapter.openDatabase();
  assert.equal(h.adapter.getRevision(), 0);

  const db = h.adapter.getDatabase();
  db.run('INSERT INTO concept (id, name) VALUES (?, ?)', ['hub-probe', 'Hub probe']);
  await h.adapter.persist();

  assert.equal(h.adapter.getRevision(), 1);
  assert.equal(h.serverRevision(), 1);
  const serverDb: Database = new SQL.Database(h.serverBytes());
  try {
    const res = serverDb.exec("SELECT name FROM concept WHERE id = 'hub-probe'");
    assert.equal(res[0].values[0][0], 'Hub probe');
  } finally {
    serverDb.close();
  }
});

test('hub adapter: open migrates a legacy-schema hub database in the mirror', async () => {
  const SQL = await initSqlJs();
  const legacy = new SQL.Database();
  legacy.run(FRESH_SQL);
  // Una base anterior a la migración de source_path: la columna no existe.
  legacy.run('ALTER TABLE learning_resource DROP COLUMN source_path;');
  legacy.run("INSERT INTO learning_resource (id, title, type) VALUES ('legacy-1', 'Legacy', 'course');");
  const legacyBytes = legacy.export();
  legacy.close();

  const h = await createHarness(SQL, true, legacyBytes);
  await h.adapter.openDatabase();
  const mirror = h.adapter.getDatabase();
  const mirrorCols = mirror.exec('PRAGMA table_info(learning_resource)')[0].values.map((r) => String(r[1]));
  assert.ok(mirrorCols.includes('source_path'), 'El espejo abre con la base del hub ya migrada');
  const row = mirror.exec("SELECT title FROM learning_resource WHERE id = 'legacy-1'");
  assert.equal(String(row[0].values[0][0]), 'Legacy', 'Los datos sobreviven a la migración');

  // La migración vive en el espejo y aterriza en el hub con el siguiente persist.
  await h.adapter.persist();
  const serverDb: Database = new SQL.Database(h.serverBytes());
  try {
    const serverCols = serverDb.exec('PRAGMA table_info(learning_resource)')[0].values.map((r) => String(r[1]));
    assert.ok(serverCols.includes('source_path'), 'El persist publica la base migrada en el hub');
  } finally {
    serverDb.close();
  }
});

test('hub adapter: a moved server revision rejects persist with StaleWriteError', async () => {
  const SQL = await initSqlJs();
  const h = await createHarness(SQL, true);
  await h.adapter.openDatabase();

  // Another client writes first: the server moves to revision 1 while this adapter still believes its base is 0.
  const other = await h.fetchFn('http://192.168.1.10:18731/api/database', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/x-sqlite3',
      'X-Hub-Base-Revision': '0'
    },
    body: h.serverBytes() as unknown as BodyInit
  });
  assert.equal(other.status, 200);
  assert.equal(h.serverRevision(), 1);

  h.adapter.getDatabase().run('INSERT INTO concept (id, name) VALUES (?, ?)', ['hub-loser', 'Loser']);
  await assert.rejects(
    h.adapter.persist(),
    (err: unknown) => {
      assert.ok(err instanceof StaleWriteError);
      assert.equal((err as StaleWriteError).persistedRevision, 1);
      return true;
    }
  );
  // After losing, the local database is stale-guarded until a reload.
  assert.throws(() => h.adapter.getDatabase(), DatabaseInitializationError);
  assert.equal(h.adapter.getStorageReport().hasUnsavedStaleEdit, true);

  // `ensureFresh()` reloads the winning snapshot and clears the guard.
  await h.adapter.ensureFresh();
  assert.equal(h.adapter.getRevision(), 1);
  assert.equal(h.adapter.getStorageReport().hasUnsavedStaleEdit, false);
});

test('hub adapter: pairing — no token fails open with hub-pairing until pairHub stores one', async () => {
  const SQL = await initSqlJs();
  const h = await createHarness(SQL, false);

  await assert.rejects(
    h.adapter.openDatabase(),
    (err: unknown) => {
      assert.ok(err instanceof DatabaseInitializationError);
      assert.equal((err as DatabaseInitializationError).failure.code, 'hub-pairing');
      assert.equal((err as DatabaseInitializationError).failure.retryable, true);
      return true;
    }
  );
  assert.equal(h.adapter.getInitFailure()?.code, 'hub-pairing');

  assert.equal(await pairHub('000000', { fetchFn: h.fetchFn, baseUrl: 'http://192.168.1.10:18731', storage: h.storage }), null);
  assert.equal(h.storage.getItem('crossedarts_hub_token'), null);

  assert.equal(await pairHub(CODE, { fetchFn: h.fetchFn, baseUrl: 'http://192.168.1.10:18731', storage: h.storage }), TOKEN);
  await h.adapter.openDatabase();
  assert.equal(h.adapter.getInitState(), 'ready');
});

test('hub adapter: destructive database operations are host-only and reject', async () => {
  const SQL = await initSqlJs();
  const h = await createHarness(SQL, true);
  await h.adapter.openDatabase();

  // Un cliente emparejado NO puede cargar presets, quitar la demo ni vaciar
  // la base del anfitrión: los cuatro métodos rechazan y la base del servidor
  // queda intacta (la revisión no se mueve).
  assert.equal(h.adapter.supportsDatabaseReset(), false);
  await assert.rejects(h.adapter.resetDemo('ai_data'), /host device|anfitrión/);
  await assert.rejects(h.adapter.loadDemoPreset('full'), /host device|anfitrión/);
  await assert.rejects(h.adapter.resetClean(), /host device|anfitrión/);
  await assert.rejects(h.adapter.removeDemoData(), /host device|anfitrión/);
  assert.equal(h.adapter.getRevision(), 0);
  assert.equal(await countLessons(SQL, h.serverBytes()), 0);

  // The hub client has no local directory picking; with an empty
  // database there is no lesson to resolve media for either.
  assert.equal(h.adapter.supportsDirectoryPick(), false);
  assert.equal(await h.adapter.getHubLanUrl(), null);
  await assert.rejects(h.adapter.mediaUrl({ lessonId: 'l-py1' }));
  await assert.rejects(h.adapter.pickDirectory());
});

test('hub adapter: mediaUrl resolves lesson media and explicit paths against the hub media list', async () => {
  const SQL = await initSqlJs();
  const h = await createHarness(SQL, true);
  await h.adapter.openDatabase();

  const db = h.adapter.getDatabase();
  db.run("INSERT INTO learning_resource (id, title, type) VALUES ('c-hub', 'Curso hub', 'COURSE')");
  db.run("INSERT INTO course (id) VALUES ('c-hub')");
  db.run("INSERT INTO module (id, course_id, title) VALUES ('m-hub', 'c-hub', 'Módulo')");
  db.run(
    "INSERT INTO lesson (id, module_id, title, media_url) VALUES ('l-hub-1', 'm-hub', 'Introducción', '01 Introducción.mp4')"
  );
  db.run(
    "INSERT INTO lesson (id, module_id, title, media_url) VALUES ('l-hub-2', 'm-hub', 'Sin archivo', '99 Inexistente.mp4')"
  );
  db.run(
    "INSERT INTO lesson (id, module_id, title, media_url) VALUES ('l-hub-3', 'm-hub', 'Sin media', NULL)"
  );

  // Lesson media: matched by exact file name against the hub list, and
  // the URL streams from the hub with the token in the query (media
  // tags cannot set the Authorization header). Path segments are
  // percent-encoded one by one.
  const url = await h.adapter.mediaUrl({ lessonId: 'l-hub-1' });
  assert.equal(
    url,
    'http://192.168.1.10:18731/api/media/file/Curso%20Python/01%20Introducci%C3%B3n.mp4?token=tok-1'
  );
  // The folder badge learns the hub media root name from the listing.
  assert.equal(h.adapter.getMountedDirectoryName(), 'Cursos');

  // Explicit paths resolve against the unfiltered list (a non-playable
  // file included), exactly like the desktop adapter.
  assert.equal(
    await h.adapter.mediaUrl({ path: 'Curso Python/notas.txt' }),
    'http://192.168.1.10:18731/api/media/file/Curso%20Python/notas.txt?token=tok-1'
  );

  // Never a dead URL: unmatched lesson media, a lesson without media,
  // an unknown lesson, a missing path and a traversal attempt all
  // reject with a clear error.
  await assert.rejects(h.adapter.mediaUrl({ lessonId: 'l-hub-2' }), /No playable local file/);
  await assert.rejects(h.adapter.mediaUrl({ lessonId: 'l-hub-3' }), /No playable local file/);
  await assert.rejects(h.adapter.mediaUrl({ lessonId: 'l-nope' }), /No playable local file/);
  await assert.rejects(h.adapter.mediaUrl({ path: 'Curso Python/falta.mp4' }), /No file at/);
  await assert.rejects(h.adapter.mediaUrl({ path: '../secret.txt' }), /escapes the hub media folder/);

  // Revoking forgets the issued URL; unknown URLs are ignored.
  h.adapter.revokeMediaUrl(url);
  h.adapter.revokeMediaUrl('http://192.168.1.10:18731/api/media/file/otra.mp4?token=tok-1');
  h.adapter.revokeAllMediaUrls();
});

test('hub adapter: mediaUrl without a stored token rejects before any request', async () => {
  const SQL = await initSqlJs();
  const h = await createHarness(SQL, false);
  await assert.rejects(h.adapter.mediaUrl({ lessonId: 'l-hub-1' }), /no hub token stored/);
  await assert.rejects(h.adapter.mediaUrl({ path: 'Curso Python/notas.txt' }), /no hub token stored/);
});
