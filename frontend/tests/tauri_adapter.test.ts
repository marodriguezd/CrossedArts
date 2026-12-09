/**
 * Tests for the TauriAdapter against a fake `invoke` that plays the Rust
 * side of the contract (`docs/tauri-hub.md` §4):
 * same command names, same argument shapes, same return shapes, backed
 * by a real in-memory sql.js database standing in for the native file.
 *
 * What this pins down: the handle round-trips CRUD through the sql.js
 * mirror, `persist()` pushes the whole file with `db_import` and the
 * persisted revision moves by exactly 1, export/import round-trips,
 * `resetDemo` loads the demo preset through `db_reset`, files and media
 * resolve inside the picked directory with `asset://` URLs, and
 * `getHubLanUrl()` returns the hub URL and pairing code.
 *
 * What it does NOT prove: the real Rust commands (the Rust agent owns
 * those; `cargo check` / `cargo test` cover them). If the real command
 * shapes ever drift from the contract, this fake goes stale with them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import initSqlJs from 'sql.js';
import type { Database, SqlJsStatic } from 'sql.js';

import { TauriAdapter } from '../src/platform/tauriAdapter.ts';
import type { DatabaseHandle } from '../src/platform/platformAdapter.ts';

const toB64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');
const fromB64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'base64'));
const SQLITE_HEADER = 'SQLite format 3\0';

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

async function createHarness(): Promise<Harness> {
  const SQL: SqlJsStatic = await initSqlJs();
  let nativeDb: Database | null = null;
  let revision = 0;
  const writeCalls: Array<{ name: string; bytes: Uint8Array }> = [];
  const dbPath = '/home/tester/CrossedArts/crossedarts.sqlite';

  const invoke = async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
    switch (cmd) {
      case 'db_init': {
        const fresh = nativeDb === null;
        if (fresh) {
          nativeDb = new SQL.Database();
          nativeDb.run(String(args?.schema_sql));
        }
        const bytes = nativeDb!.export();
        return { revision, size_bytes: bytes.byteLength, db_path: dbPath, fresh };
      }
      case 'db_export': {
        const bytes = nativeDb!.export();
        return { data_b64: toB64(bytes), revision, size_bytes: bytes.byteLength };
      }
      case 'db_import': {
        const bytes = fromB64(String(args?.data_b64));
        if (String.fromCharCode(...bytes.slice(0, 16)) !== SQLITE_HEADER) {
          throw new Error('corrupt-storage: invalid SQLite header');
        }
        nativeDb = new SQL.Database(bytes);
        revision += 1;
        return { revision };
      }
      case 'db_reset': {
        nativeDb = new SQL.Database();
        nativeDb.run(String(args?.sql));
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
        const bytes = fromB64(String(args?.data_b64));
        writeCalls.push({ name: String(args?.name), bytes });
        return { path: `/home/tester/Media/${String(args?.name)}` };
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
  const lessons = adapter
    .getDatabase()
    .exec("SELECT id, media_url FROM lesson WHERE id = 'l-py1'");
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

  // The demo lesson l-py1 links 01-numpy-vectors.mp4: same tiered
  // matching as the web service resolves it inside the mounted folder.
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
