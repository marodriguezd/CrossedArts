/**
 * Contract tests for the platform adapter (step 1 of the data
 * abstraction, routing phase): every data access the app performs goes
 * through `platformAdapter`, so the adapter itself must honour the
 * contract the bridge used to provide — handle CRUD, CAS persist,
 * whole-database export/import, monotone revisions, external-change
 * notification, and the "media URLs are never persisted" rule.
 *
 * Runs in Node like the rest of the suite (`fake-indexeddb` stands in
 * for IndexedDB; there is no browser, so directory pick is unsupported
 * and every `mediaUrl()` resolves against no mounted folder).
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import 'fake-indexeddb/auto';

import { dbBridge } from '../src/db/sqliteBridge.ts';
import { getDatabaseTables } from '../src/db/exportImport.ts';
import {
  platformAdapter,
  StaleWriteError,
  type DatabaseHandle
} from '../src/platform/index.ts';

function readConcept(db: DatabaseHandle, id: string): Array<Record<string, unknown>> {
  const res = db.exec('SELECT id, name, description FROM concept WHERE id = ?', [id]);
  if (!res.length) return [];
  return res[0].values.map((row) => ({
    id: row[0],
    name: row[1],
    description: row[2]
  }));
}

test('adapter contract: open + handle round-trip CRUD (exec / run / getRowsModified)', async () => {
  await platformAdapter.openDatabase();
  const db = platformAdapter.getDatabase();

  db.run('INSERT INTO concept (id, name, description) VALUES (?, ?, ?)', [
    'adapter-probe',
    'Adapter probe',
    'created through the adapter handle'
  ]);
  assert.equal(db.getRowsModified(), 1);
  assert.equal(readConcept(db, 'adapter-probe')[0]?.name, 'Adapter probe');

  db.run('UPDATE concept SET description = ? WHERE id = ?', [
    'updated through the adapter handle',
    'adapter-probe'
  ]);
  assert.equal(db.getRowsModified(), 1);
  assert.equal(
    readConcept(db, 'adapter-probe')[0]?.description,
    'updated through the adapter handle'
  );

  db.run('DELETE FROM concept WHERE id = ?', ['adapter-probe']);
  assert.equal(db.getRowsModified(), 1);
  assert.equal(readConcept(db, 'adapter-probe').length, 0);
});

test('adapter contract: revisions are monotone across a persist', async () => {
  await platformAdapter.openDatabase();
  const revisionBefore = platformAdapter.getRevision();
  const dataRevisionBefore = platformAdapter.getDataRevision();

  const db = platformAdapter.getDatabase();
  db.run('INSERT INTO concept (id, name) VALUES (?, ?)', ['adapter-rev', 'Revision probe']);
  await platformAdapter.persist();
  assert.ok(platformAdapter.getRevision() > revisionBefore);
  assert.ok(platformAdapter.getDataRevision() > dataRevisionBefore);

  db.run('DELETE FROM concept WHERE id = ?', ['adapter-rev']);
  await platformAdapter.persist();
});

test('adapter contract: mediaUrl never persists a URL in SQLite', async () => {
  await platformAdapter.openDatabase();
  await platformAdapter.loadDemoPreset('full');
  const db = platformAdapter.getDatabase();
  const lessons = db.exec('SELECT id FROM lesson LIMIT 1');
  assert.ok(lessons.length && lessons[0].values.length > 0, 'demo preset has a lesson');
  const lessonId = String(lessons[0].values[0][0]);

  // No folder is mounted in Node, so resolving a lesson URL must reject
  // instead of returning a dead URL.
  await assert.rejects(platformAdapter.mediaUrl({ lessonId }));
  await assert.rejects(platformAdapter.mediaUrl({ path: '01-intro.mp4' }));

  // And the rejected attempts must not have left a `blob:` URL anywhere:
  // no table may hold one, in any text cell.
  for (const table of getDatabaseTables()) {
    const res = db.exec(`SELECT * FROM ${table}`);
    if (!res.length) continue;
    for (const row of res[0].values) {
      for (const value of row) {
        assert.ok(
          typeof value !== 'string' || !value.includes('blob:'),
          `table ${table} must never store a blob: URL`
        );
      }
    }
  }
});

test('adapter contract: exportDatabase / importDatabase round-trip through the adapter', async () => {
  await platformAdapter.openDatabase();
  const snapshot = platformAdapter.exportDatabase();
  assert.ok(snapshot.length > 0);

  const db = platformAdapter.getDatabase();
  db.run('INSERT INTO concept (id, name) VALUES (?, ?)', ['adapter-snap', 'Snapshot probe']);
  assert.equal(readConcept(db, 'adapter-snap').length, 1);

  await platformAdapter.importDatabase(snapshot);
  assert.equal(readConcept(platformAdapter.getDatabase(), 'adapter-snap').length, 0);
});

test('adapter contract: supportsDirectoryPick is false and the hub URL is null in Node', async () => {
  assert.equal(platformAdapter.supportsDirectoryPick(), false);
  assert.equal(await platformAdapter.getHubLanUrl(), null);
});

test('adapter contract: a lost CAS persist rejects with StaleWriteError and fires onExternalChange', async () => {
  await platformAdapter.openDatabase();
  // Clean slate for the CAS duel: whatever the earlier tests persisted
  // is the shared revision both tabs start from.
  await platformAdapter.persist();
  const sharedRevision = platformAdapter.getRevision();

  let externalChanges = 0;
  const unsubscribe = platformAdapter.onExternalChange(() => {
    externalChanges += 1;
  });
  try {
    // A second tab: its own bridge instance over the same IndexedDB.
    const peer = new (dbBridge.constructor as any)();
    await peer.init();
    assert.equal(peer.getRevision(), sharedRevision);
    peer.getDatabase().run('INSERT INTO concept (id, name) VALUES (?, ?)', ['peer-row', 'Peer tab']);
    await peer.persist();
    assert.ok(peer.getRevision() > sharedRevision);

    // This tab edits on top of the revision it knew and loses the CAS.
    const db = platformAdapter.getDatabase();
    db.run('INSERT INTO concept (id, name) VALUES (?, ?)', ['loser-row', 'Losing tab']);
    await assert.rejects(platformAdapter.persist(), StaleWriteError);
    assert.equal(platformAdapter.getStorageReport().state, 'stale-other-tab');
    assert.equal(externalChanges, 1, 'losing the CAS must notify external-change listeners');

    // Recovery: reloading the winning snapshot makes the adapter usable again.
    await platformAdapter.ensureFresh();
    assert.equal(platformAdapter.getRevision(), peer.getRevision());
    assert.equal(readConcept(platformAdapter.getDatabase(), 'peer-row').length, 1);
    assert.equal(readConcept(platformAdapter.getDatabase(), 'loser-row').length, 0);
  } finally {
    unsubscribe();
  }
});
