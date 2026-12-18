// shapes ever drift from the contract, this fake goes stale with them.
import test from 'node:test';
import assert from 'node:assert/strict';

import initSqlJs from 'sql.js';
import type { Database, SqlJsStatic } from 'sql.js';

import { TauriAdapter } from '../src/platform/tauriAdapter.ts';
import type { DatabaseHandle } from '../src/platform/platformAdapter.ts';
import { KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL, SCHEMA_SQL } from '../src/db/schema.ts';

const toB64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');
const fromB64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'base64'));
const SQLITE_HEADER = 'SQLite format 3\0';

// Tauri v2 resuelve cada argumento por el nombre del parámetro Rust convertido
// a camelCase (schema_sql → schemaSql, data_b64 → dataB64): si la clave JS no
// coincide, el comando ni se ejecuta y el runtime responde «command X missing
// required key Y». Este fake reproduce ese comportamiento —exige las claves
// camelCase y lanza el mismo error que el runtime— para que un renombre de
// claves rompa el contrato aquí y no en la app empaquetada. (La 1.0.0 pasó
// schema_sql/data_b64 en snake_case y la app de escritorio no arrancaba; el
// escaneo estático que lo prohíbe vive en tauri_invoke_args.test.ts.)
function requiredArg(cmd: string, args: Record<string, unknown> | undefined, key: string): string {
  const value = args?.[key];
  if (typeof value !== 'string') {
    throw new Error(`invalid args \`${key}\` for command \`${cmd}\`: command ${cmd} missing required key ${key}`);
  }
  return value;
}

const MEDIA_ENTRIES = [
  { name: '01-numpy-vectors.mp4', relativePath: '01-numpy-vectors.mp4', kind: 'file' },
  { name: '02-embeddings-space.mp4', relativePath: '02-embeddings-space.mp4', kind: 'file' },
  { name: 'notes', relativePath: 'notes', kind: 'directory' }
] as const;

interface Harness {
  adapter: TauriAdapter;
  revision: () => number;
  nativeDb: () => Database | null;
  writeCalls: Array<{ name: string; bytes: Uint8Array }>;
}

async function createHarness(seed?: (SQL: SqlJsStatic) => Database): Promise<Harness> {
  const SQL: SqlJsStatic = await initSqlJs();
  let nativeDb: Database | null = seed ? seed(SQL) : null;
  let revision = 0;
  const writeCalls: Array<{ name: string; bytes: Uint8Array }> = [];
  const dbPath = '/home/tester/CrossedArts/crossedarts.sqlite';

  const invoke = async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
    switch (cmd) {
      case 'db_init': {
        const fresh = nativeDb === null;
        if (fresh) {
          nativeDb = new SQL.Database();
          nativeDb.run(requiredArg(cmd, args, 'schemaSql'));
        }
        const bytes = nativeDb!.export();
        return { revision, size_bytes: bytes.byteLength, db_path: dbPath, fresh };
      }
      case 'db_export': {
        const bytes = nativeDb!.export();
        return { data_b64: toB64(bytes), revision, size_bytes: bytes.byteLength };
      }
      case 'db_import': {
        const bytes = fromB64(requiredArg(cmd, args, 'dataB64'));
        if (String.fromCharCode(...bytes.slice(0, 16)) !== SQLITE_HEADER) {
          throw new Error('corrupt-storage: invalid SQLite header');
        }
        nativeDb = new SQL.Database(bytes);
        revision += 1;
        return { revision };
      }
      case 'db_reset': {
        nativeDb = new SQL.Database();
        nativeDb.run(requiredArg(cmd, args, 'sql'));
        revision += 1;
        return { revision };
      }
      case 'db_bump_revision': {
        revision += 1;
        return { revision };
      }
      case 'db_status': {
        const bytes = nativeDb!.export();
        return { revision, size_bytes: bytes.byteLength, db_path: dbPath };
      }
      case 'fs_pick_directory':
        return { name: 'Media', path: '/home/tester/Media' };
      case 'fs_list_directory':
        return [...MEDIA_ENTRIES];
      case 'fs_read_file':
        return { data_b64: toB64(new TextEncoder().encode('fake-video-bytes')) };
      case 'fs_write_file': {
        const bytes = fromB64(requiredArg(cmd, args, 'dataB64'));
        writeCalls.push({ name: requiredArg(cmd, args, 'name'), bytes });
        return { path: `/home/tester/Media/${requiredArg(cmd, args, 'name')}` };
      }
      case 'hub_info':
        return { url: 'http://192.168.1.10:18731', pairing_code: '123456', port: 18731 };
      default:
        throw new Error(`unexpected command ${cmd}`);
    }
  };

  const adapter = new TauriAdapter({
    invoke,
    convertFileSrc: (p: string) => `asset://localhost/${encodeURIComponent(p)}`,
    listen: async () => async () => undefined
  });
  return {
    adapter,
    revision: () => revision,
    nativeDb: () => nativeDb,
    writeCalls
  };
}

function readConcept(db: DatabaseHandle, id: string): string | null {
  const res = db.exec('SELECT name FROM concept WHERE id = ?', [id]);
  if (!res.length || !res[0].values.length) return null;
  return String(res[0].values[0][0]);
}

test('tauri adapter: open + handle round-trip CRUD (exec / run / getRowsModified)', async () => {
  const { adapter } = await createHarness();
  await adapter.openDatabase();
  const db = adapter.getDatabase();

  db.run('INSERT INTO concept (id, name, description) VALUES (?, ?, ?)', [
    'tauri-probe',
    'Tauri probe',
    'created through the tauri handle'
  ]);
  assert.equal(db.getRowsModified(), 1);
  assert.equal(readConcept(db, 'tauri-probe'), 'Tauri probe');

  db.run('UPDATE concept SET name = ? WHERE id = ?', ['Tauri probe updated', 'tauri-probe']);
  assert.equal(db.getRowsModified(), 1);
  assert.equal(readConcept(db, 'tauri-probe'), 'Tauri probe updated');

  db.run('DELETE FROM concept WHERE id = ?', ['tauri-probe']);
  assert.equal(db.getRowsModified(), 1);
  assert.equal(readConcept(db, 'tauri-probe'), null);
});

test('tauri adapter: revisions are monotone across a persist, and the native file gets the row', async () => {
  const h = await createHarness();
  const { adapter } = h;
  await adapter.openDatabase();
  const revisionBefore = adapter.getRevision();
  const dataRevisionBefore = adapter.getDataRevision();

  const db = adapter.getDatabase();
  db.run('INSERT INTO concept (id, name) VALUES (?, ?)', ['tauri-rev', 'Revision probe']);
  await adapter.persist();

  assert.equal(adapter.getRevision(), revisionBefore + 1);
  assert.equal(h.revision(), revisionBefore + 1);
  assert.ok(adapter.getDataRevision() > dataRevisionBefore);

  // The native side (the fake's "file") holds the row after persist.
  const native = h.nativeDb()!;
  const res = native.exec("SELECT name FROM concept WHERE id = 'tauri-rev'");
  assert.equal(res[0].values[0][0], 'Revision probe');
});

test('tauri adapter: open migrates a legacy-schema native database and lands the migration', async () => {
  const h = await createHarness((SQL) => {
    const legacy = new SQL.Database();
    legacy.run(
      [
        SCHEMA_SQL,
        KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL,
        'CREATE INDEX IF NOT EXISTS idx_flashcard_lesson ON flashcard(lesson_id);'
      ].join('\n')
    );
    // Una base anterior a la migración de source_path: la columna no existe.
    legacy.run('ALTER TABLE learning_resource DROP COLUMN source_path;');
    legacy.run("INSERT INTO learning_resource (id, title, type) VALUES ('legacy-1', 'Legacy', 'course');");
    return legacy;
  });
  await h.adapter.openDatabase();
  const mirror = h.adapter.getDatabase();
  const mirrorCols = mirror.exec('PRAGMA table_info(learning_resource)')[0].values.map((r) => String(r[1]));
  assert.ok(mirrorCols.includes('source_path'), 'El espejo abre con la base ya migrada');
  const row = mirror.exec("SELECT title FROM learning_resource WHERE id = 'legacy-1'");
  assert.equal(String(row[0].values[0][0]), 'Legacy', 'Los datos sobreviven a la migración');
  const nativeCols = h
    .nativeDb()!
    .exec('PRAGMA table_info(learning_resource)')[0]
    .values.map((r) => String(r[1]));
  assert.ok(
    nativeCols.includes('source_path'),
    'La migración aterriza en el archivo nativo con el persist de apertura'
  );
});

test('tauri adapter: export/import round-trip and resetDemo loads the demo preset', async () => {
  const { adapter } = await createHarness();
  await adapter.openDatabase();
  const snapshot = adapter.exportDatabase();
  assert.ok(snapshot.length > 0);

  const db = adapter.getDatabase();
  db.run('INSERT INTO concept (id, name) VALUES (?, ?)', ['tauri-snap', 'Snapshot probe']);
  assert.equal(readConcept(db, 'tauri-snap'), 'Snapshot probe');

  await adapter.importDatabase(snapshot);
  assert.equal(readConcept(adapter.getDatabase(), 'tauri-snap'), null);

  await adapter.resetDemo('ai_data');
  const lessons = adapter.getDatabase().exec("SELECT id, media_url FROM lesson WHERE id = 'l-py1'");
  assert.equal(lessons[0].values.length, 1);
  assert.equal(lessons[0].values[0][1], '01-numpy-vectors.mp4');
});

test('tauri adapter: files and media resolve inside the picked directory', async () => {
  const { adapter } = await createHarness();
  await adapter.openDatabase();
  await adapter.resetDemo('ai_data');

  const dir = await adapter.pickDirectory();
  assert.ok(dir);
  assert.equal(dir.kind, 'path');
  if (dir.kind === 'path') assert.equal(dir.path, '/home/tester/Media');
  assert.equal(adapter.getMountedDirectoryName(), 'Media');

  const entries = await adapter.listDirectory(dir);
  assert.equal(entries.length, 3);
  assert.ok(entries.some((e) => e.relativePath === '01-numpy-vectors.mp4'));

  const bytes = await adapter.readFile({
    name: '01-numpy-vectors.mp4',
    relativePath: '01-numpy-vectors.mp4',
    kind: 'file'
  });
  assert.equal(new TextDecoder().decode(bytes), 'fake-video-bytes');

  const pathUrl = await adapter.mediaUrl({ path: '01-numpy-vectors.mp4' });
  assert.ok(pathUrl.startsWith('asset://localhost/'));

  // The demo lesson l-py1 links 01-numpy-vectors.mp4: same tiered matching as the web service resolves it inside the mounted folder.
  const lessonUrl = await adapter.mediaUrl({ lessonId: 'l-py1' });
  assert.ok(lessonUrl.startsWith('asset://localhost/'));
  assert.ok(lessonUrl.includes('01-numpy-vectors'));

  await assert.rejects(adapter.mediaUrl({ lessonId: 'no-such-lesson' }));
  await assert.rejects(adapter.mediaUrl({ path: '../escape.mp4' }));
  await assert.rejects(adapter.mediaUrl({ path: 'missing.mp4' }));

  // `asset://` URLs are tracked, not revoked: forgetting one is silent.
  adapter.revokeMediaUrl(pathUrl);
  adapter.revokeAllMediaUrls();
});

test('tauri adapter: hub URL, storage report and recovery export', async () => {
  const h = await createHarness();
  const { adapter } = h;
  await adapter.openDatabase();

  const hub = await adapter.getHubLanUrl();
  assert.deepEqual(hub, { url: 'http://192.168.1.10:18731', pairingCode: '123456' });

  const report = adapter.getStorageReport();
  assert.equal(report.hasIndexedDB, false);
  assert.equal(report.hasUnsavedStaleEdit, false);
  assert.equal(report.state, 'ready');
  assert.ok(report.databaseSizeBytes > 0);

  const estimate = await adapter.getStorageEstimate();
  assert.ok(estimate && estimate.usage === report.databaseSizeBytes);
  assert.equal(estimate.quota, undefined);
  assert.equal(await adapter.requestPersistentStorage(), true);

  const name = await adapter.exportPersistedRecovery();
  assert.ok(name && name.startsWith('recovery-') && name.endsWith('.sqlite'));
  assert.equal(h.writeCalls.length, 1);
  assert.equal(h.writeCalls[0].name, name);
});
