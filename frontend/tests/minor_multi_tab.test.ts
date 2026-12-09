import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import initSqlJs from 'sql.js';
import { dbBridge, StaleWriteError } from '../src/db/sqliteBridge.ts';
import { dao } from '../src/db/dao.ts';

// ===========================================================================
// Punto 12 (menores), bloque multi-pestaña residual: I5 + I6.
//
//   I5 — `resetDemo()` / `resetClean()` / `loadDemoPreset()` /
//   `importDatabase()` seguros ante pestaña obsoleta: comprueban la
//   revisión remota ANTES de sustituir la base en memoria y, si el
//   persist CAS falla, conservan la base en memoria intacta y dejan el
//   estado `stale-other-tab` visible (banner del punto 2) en vez de una
//   base silenciosamente distinta.
//
//   I6 — `reloadFromPeerRevision()` con integridad: `quick_check` y
//   validación de esquema antes de adoptar la base del par; si la
//   migración/integridad falla, el error se propaga y la pestaña conserva
//   su base anterior (con el marcador obsoleto para reintentar), en vez
//   de un `console.warn` que la dejaba sobre una base dudosa.
//
// Estos tests usan IndexedDB real (`fake-indexeddb`) y el singleton del
// bridge, como `multi_tab_cas.test.ts` B.6: la "otra pestaña" es una
// escritura directa en el mismo almacén (`CrossedArts_IDB`) con una
// revisión mayor, y el aviso de canal se simula poniendo
// `remoteRevision` (costura solo de test; en el navegador la pone el
// `BroadcastChannel` del bridge).
// ===========================================================================

const bridgeAny = dbBridge as unknown as Record<string, unknown>;
const persistedRevision = (): number => Number(bridgeAny.persistedRevision ?? 0);
const remoteRevision = (): number => Number(bridgeAny.remoteRevision ?? 0);
function setRemoteRevision(n: number): void {
  (bridgeAny as any).remoteRevision = n;
}

function openIdb(): Promise<any> {
  const indexedDB = (globalThis as any).indexedDB;
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('CrossedArts_IDB', 1);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Escritura de "otra pestaña": snapshot + metadatos en UNA transacción. */
async function peerWrite(bytes: Uint8Array, revision: number): Promise<void> {
  const idb = await openIdb();
  await new Promise<void>((resolve, reject) => {
    const tx = idb.transaction('crossedarts_sqlite_store', 'readwrite');
    const store = tx.objectStore('crossedarts_sqlite_store');
    store.put(bytes, 'current_database_bytes');
    store.put(
      { revision, lastWriterTabId: 'tab-peer', updatedAt: Date.now() },
      'coordinator_meta'
    );
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  idb.close();
}

async function readPeerBytes(): Promise<Uint8Array | null> {
  const idb = await openIdb();
  const bytes = await new Promise<any>((resolve, reject) => {
    const tx = idb.transaction('crossedarts_sqlite_store', 'readonly');
    const req = tx.objectStore('crossedarts_sqlite_store').get('current_database_bytes');
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
  idb.close();
  return bytes ? new Uint8Array(bytes) : null;
}

/**
 * Repara el estado tras un rechazo: la otra pestaña "gana" con bytes
 * buenos y esta pestaña los adopta con `ensureFresh()`.
 */
async function adoptPeer(bytes: Uint8Array): Promise<void> {
  const target = persistedRevision() + 1;
  await peerWrite(bytes, target);
  setRemoteRevision(target);
  await dbBridge.ensureFresh();
  assert.equal(persistedRevision(), target, 'Adoptamos la revisión del par');
  assert.equal(dbBridge.getStorageReport().state, 'ready', 'Tras adoptar, estado listo');
}

/** Lectura en memoria aunque la pestaña esté obsoleta (vía de recuperación). */
function countRowsInMemory(sql: string): number {
  const db = dbBridge.getDatabaseForRecovery();
  assert.ok(db, 'Hay base de datos en memoria');
  const res = db.exec(sql);
  return Number(res[0].values[0][0]);
}

function hasCourseInMemory(title: string): boolean {
  // El título del curso vive en learning_resource, no en course.
  return countRowsInMemory(`SELECT COUNT(*) FROM learning_resource WHERE title = '${title}';`) > 0;
}

async function buildDummyDbBytes(): Promise<Uint8Array> {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const wasmPath = path.resolve('public/sql-wasm.wasm');
  const SQL = await initSqlJs({
    wasmBinary: new Uint8Array(fs.readFileSync(wasmPath)).buffer as ArrayBuffer
  });
  const dummy = new SQL.Database();
  dummy.run('CREATE TABLE dummy (x TEXT); INSERT INTO dummy VALUES (\'nada\');');
  return dummy.export();
}

// ---------------------------------------------------------------------------
// Baseline y camino feliz (el nuevo `commitReplacement` no rompe el reset).
// ---------------------------------------------------------------------------

test('I5.1 init siembra la demo completa y el reset limpio + preset siguen funcionando', async () => {
  await dbBridge.init();
  await dbBridge.persist();
  assert.equal(countRowsInMemory('SELECT COUNT(*) FROM course;'), 3, 'Demo completa: 3 cursos');

  await dbBridge.resetClean();
  assert.equal(countRowsInMemory('SELECT COUNT(*) FROM course;'), 0, 'resetClean vacía la base');
  assert.equal(dbBridge.getStorageReport().state, 'persisted', 'El reset limpio persiste');

  await dbBridge.loadDemoPreset('full');
  assert.equal(countRowsInMemory('SELECT COUNT(*) FROM course;'), 3, 'loadDemoPreset(full) restaura la demo');
});

// ---------------------------------------------------------------------------
// I5 — resetDemo / resetClean / importDatabase ante pestaña obsoleta.
// ---------------------------------------------------------------------------

test('I5.2 resetClean con otra pestaña por delante (revisión persistida) rechaza y conserva la memoria', async () => {
  const created = await dao.createCourse({ title: 'Curso Testigo I5', category: 'Prueba', difficulty: 'BEGINNER' });
  assert.ok(created.id, 'Curso testigo creado');
  await dbBridge.persist();
  const goodBytes = dbBridge.exportDatabase();

  // La otra pestaña persiste el mismo snapshot con una revisión mayor.
  await peerWrite(goodBytes, persistedRevision() + 1);

  await assert.rejects(
    dbBridge.resetClean(),
    (err: unknown) => err instanceof StaleWriteError,
    'El reset obsoleto rechaza con StaleWriteError'
  );

  // La memoria NO es la base vacía: el curso testigo sigue ahí.
  assert.ok(hasCourseInMemory('Curso Testigo I5'), 'La base en memoria conserva el curso testigo');
  assert.equal(countRowsInMemory('SELECT COUNT(*) FROM course;'), 4, 'Ningún curso se perdió');
  assert.equal(dbBridge.getStorageReport().state, 'stale-other-tab', 'El estado obsoleto queda visible');
  assert.equal(
    dbBridge.getStorageReport().hasUnsavedStaleEdit,
    false,
    'No hay "edición sin guardar": lo perdido es el intento de reset, no datos'
  );
  // El snapshot ganador en IndexedDB sigue intacto.
  assert.deepEqual(await readPeerBytes(), goodBytes, 'IndexedDB conserva el snapshot del par');

  await adoptPeer(goodBytes);
  assert.ok(hasCourseInMemory('Curso Testigo I5'), 'Tras adoptar, el testigo sigue presente');
});

test('I5.3 resetDemo con aviso de canal (remoteRevision) rechaza antes de tocar la memoria', async () => {
  assert.ok(hasCourseInMemory('Curso Testigo I5'), 'Precondición: el testigo sigue en memoria');
  setRemoteRevision(persistedRevision() + 3);

  await assert.rejects(
    dbBridge.resetDemo('full'),
    (err: unknown) => err instanceof StaleWriteError,
    'El reset con aviso de canal rechaza con StaleWriteError'
  );
  assert.ok(hasCourseInMemory('Curso Testigo I5'), 'La demo no pisó el trabajo en memoria');
  assert.equal(dbBridge.getStorageReport().state, 'stale-other-tab', 'El estado obsoleto queda visible');

  // Limpieza de la costura de test: sin aviso remoto, la pestaña vuelve a
  // poder persistir con normalidad.
  setRemoteRevision(0);
  await dbBridge.persist();
  assert.equal(dbBridge.getStorageReport().state, 'persisted');
});

test('I5.4 Una escritura del par ENTRE la comprobación y el commit CAS también conserva la memoria', async () => {
  // La carrera real: el par escribe después de que la comprobación leyó la
  // revisión antigua pero antes de que el CAS comprometa. Se simula con un
  // stub de `loadPersistedMeta` que escribe como el par en su primera
  // llamada y devuelve la revisión antigua (la que vio la comprobación).
  const originalLoadMeta = (bridgeAny as any).loadPersistedMeta.bind(dbBridge);
  let raced = false;
  (bridgeAny as any).loadPersistedMeta = async () => {
    if (!raced) {
      raced = true;
      await peerWrite(dbBridge.exportDatabase(), persistedRevision() + 1);
      return { revision: persistedRevision(), lastWriterTabId: 'tab-self', updatedAt: Date.now() };
    }
    return originalLoadMeta();
  };
  try {
    await assert.rejects(
      dbBridge.resetClean(),
      (err: unknown) => err instanceof StaleWriteError,
      'El CAS rechaza la carrera y el error conserva su identidad'
    );
  } finally {
    delete (bridgeAny as any).loadPersistedMeta;
  }
  assert.ok(raced, 'La carrera se produjo de verdad');
  assert.ok(hasCourseInMemory('Curso Testigo I5'), 'La memoria conserva el testigo tras perder la carrera');
  assert.equal(dbBridge.getStorageReport().state, 'stale-other-tab', 'El estado obsoleto queda visible');

  await adoptPeer(dbBridge.exportDatabase());
});

test('I5.5 importDatabase con otra pestaña por delante rechaza con StaleWriteError y conserva la memoria', async () => {
  const goodBytes = dbBridge.exportDatabase();
  await peerWrite(goodBytes, persistedRevision() + 1);

  await assert.rejects(
    dbBridge.importDatabase(goodBytes),
    (err: unknown) => err instanceof StaleWriteError,
    'El import obsoleto rechaza con StaleWriteError (sin envolver en Error genérico)'
  );
  assert.ok(hasCourseInMemory('Curso Testigo I5'), 'La memoria conserva el testigo tras el import rechazado');
  assert.equal(dbBridge.getStorageReport().state, 'stale-other-tab', 'El estado obsoleto queda visible');
  assert.deepEqual(await readPeerBytes(), goodBytes, 'IndexedDB conserva el snapshot del par');

  await adoptPeer(goodBytes);
});

test('I5.6 importDatabase en camino feliz restaura la demo sobre una base limpia', async () => {
  const demoBytes = dbBridge.exportDatabase();
  await dbBridge.resetClean();
  assert.equal(countRowsInMemory('SELECT COUNT(*) FROM course;'), 0, 'Base limpia antes del import');

  await dbBridge.importDatabase(demoBytes);
  assert.equal(countRowsInMemory('SELECT COUNT(*) FROM course;'), 4, 'El import restaura los cursos (3 demo + testigo)');
  assert.equal(dbBridge.getStorageReport().state, 'persisted', 'El import persiste');
});

test('I5.7 importDatabase con cabecera inválida rechaza sin tocar la memoria', async () => {
  await assert.rejects(
    dbBridge.importDatabase(new Uint8Array([0, 1, 2, 3])),
    /SQLite format 3|header|cabecera/i,
    'Archivo sin cabecera SQLite rechaza'
  );
  assert.equal(countRowsInMemory('SELECT COUNT(*) FROM course;'), 4, 'La memoria sigue intacta');
});

// ---------------------------------------------------------------------------
// I6 — reloadFromPeerRevision con integridad.
// ---------------------------------------------------------------------------

test('I6.1 La recarga feliz adopta el snapshot del par (flujo CAS multi-pestaña intacto)', async () => {
  const db = dbBridge.getDatabase();
  db.run(
    "INSERT INTO learning_resource (id, title, description, cover_path, category, status, source_path, type, created_at, updated_at) VALUES ('peer-resource', 'Recurso del par', '', '', 'Test', 'active', '', 'course', '2026-12-09', '2026-12-09');"
  );
  const peerBytes = dbBridge.exportDatabase();
  // La memoria vuelve a no tener el recurso: solo el par lo tiene.
  db.run("DELETE FROM learning_resource WHERE id = 'peer-resource';");
  assert.equal(
    countRowsInMemory("SELECT COUNT(*) FROM learning_resource WHERE id = 'peer-resource';"),
    0,
    'La memoria aún no tiene el recurso del par'
  );

  await adoptPeer(peerBytes);
  assert.equal(
    countRowsInMemory("SELECT COUNT(*) FROM learning_resource WHERE id = 'peer-resource';"),
    1,
    'La recarga adopta el recurso del par'
  );
});

test('I6.2 La recarga rechaza un snapshot del par que falla quick_check y conserva la base anterior', async () => {
  assert.ok(
    countRowsInMemory("SELECT COUNT(*) FROM learning_resource WHERE id = 'peer-resource';") === 1,
    'Precondición: el recurso del par está en memoria'
  );
  const goodBytes = dbBridge.exportDatabase();
  assert.ok(goodBytes.length > 12288, 'La demo es lo bastante grande para corromper una página');
  const corrupt = new Uint8Array(goodBytes);
  corrupt.fill(0, 8192, 12288); // página 3 a cero: quick_check la detecta

  await peerWrite(corrupt, persistedRevision() + 1);
  setRemoteRevision(persistedRevision() + 1);

  await assert.rejects(dbBridge.ensureFresh(), /Integridad|integrity|malformed|corrupt/i, 'quick_check fallido propaga el error');
  assert.equal(
    countRowsInMemory("SELECT COUNT(*) FROM learning_resource WHERE id = 'peer-resource';"),
    1,
    'La base en memoria conserva el recurso del par (no se adoptó la corrupta)'
  );
  assert.equal(dbBridge.getStorageReport().state, 'stale-other-tab', 'El estado obsoleto queda visible para reintentar');
  assert.ok(remoteRevision() > persistedRevision(), 'El marcador obsoleto se conserva: un Recargar posterior puede reintentar');

  await adoptPeer(goodBytes);
});

test('I6.3 La recarga rechaza un snapshot del par sin el esquema de CrossedArts', async () => {
  const goodBytes = dbBridge.exportDatabase();
  const dummyBytes = await buildDummyDbBytes();

  await peerWrite(dummyBytes, persistedRevision() + 1);
  setRemoteRevision(persistedRevision() + 1);

  await assert.rejects(dbBridge.ensureFresh(), /Falta la tabla|note|learning_resource/i, 'La validación de esquema propaga el error');
  assert.equal(
    countRowsInMemory("SELECT COUNT(*) FROM learning_resource WHERE id = 'peer-resource';"),
    1,
    'La base en memoria sigue intacta tras el esquema inválido'
  );
  assert.equal(dbBridge.getStorageReport().state, 'stale-other-tab', 'El estado obsoleto queda visible');

  await adoptPeer(goodBytes);
});

test('I6.4 La recarga rechaza bytes del par con cabecera inválida o truncados', async () => {
  const goodBytes = dbBridge.exportDatabase();

  await peerWrite(new Uint8Array(100), persistedRevision() + 1);
  setRemoteRevision(persistedRevision() + 1);
  await assert.rejects(dbBridge.ensureFresh(), /header|cabecera/i, 'Cabecera inválida propaga el error');
  assert.equal(
    countRowsInMemory("SELECT COUNT(*) FROM learning_resource WHERE id = 'peer-resource';"),
    1,
    'La memoria sigue intacta tras la cabecera inválida'
  );

  const truncated = goodBytes.slice(0, Math.floor(goodBytes.length / 2));
  await peerWrite(truncated, persistedRevision() + 1);
  setRemoteRevision(persistedRevision() + 1);
  await assert.rejects(dbBridge.ensureFresh(), /malformed|Integridad|database/i, 'Bytes truncados propagan el error');
  assert.equal(
    countRowsInMemory("SELECT COUNT(*) FROM learning_resource WHERE id = 'peer-resource';"),
    1,
    'La memoria sigue intacta tras los bytes truncados'
  );

  await adoptPeer(goodBytes);
});

// ---------------------------------------------------------------------------
// Contrato (inspección de fuente, patrón de multi_tab_cas.test.ts B.7).
// ---------------------------------------------------------------------------

test('I5.8 Los reemplazos comprueban la revisión remota y solo sustituyen tras el commit CAS', () => {
  const source = readFileSync(new URL('../src/db/sqliteBridge.ts', import.meta.url), 'utf8');

  for (const fn of ['resetDemo', 'resetClean', 'importDatabase']) {
    const start = source.indexOf(`public async ${fn}(`);
    assert.ok(start >= 0, `${fn} existe`);
    const body = source.slice(start, source.indexOf('\n  }', start));
    assert.match(body, /assertFreshBeforeReplace\(\)/, `${fn} comprueba la revisión remota antes de sustituir`);
  }
  assert.match(
    source,
    /private async commitReplacement\(candidate: Database\)/,
    'Existe el commit de reemplazo que sustituye solo tras el CAS'
  );
  assert.match(
    source,
    /if \(err instanceof StaleWriteError\) throw err;/,
    'importDatabase no envuelve StaleWriteError en un Error genérico'
  );
});

test('I6.5 reloadFromPeerRevision verifica integridad y esquema, y ya no traga el fallo de migración', () => {
  const source = readFileSync(new URL('../src/db/sqliteBridge.ts', import.meta.url), 'utf8');
  const start = source.indexOf('private async reloadFromPeerRevision');
  assert.ok(start >= 0, 'reloadFromPeerRevision existe');
  const body = source.slice(start, source.indexOf('\n  }', start));

  assert.match(body, /PRAGMA quick_check/, 'La recarga ejecuta quick_check antes de adoptar');
  assert.match(body, /this\.validateDatabaseSchema\(reloaded\)/, 'La recarga valida el esquema antes de adoptar');
  assert.match(body, /this\.applyMigrationsAndCompleteSchema\(reloaded\)/, 'La recarga sigue migrando el snapshot del par');
  assert.doesNotMatch(
    body,
    /console\.warn\('\[CrossedArts Storage\] Advertencia durante migración/,
    'El fallo de migración ya no se traga con console.warn'
  );
  assert.match(body, /throw err;/, 'El fallo de integridad/migración se propaga');
  assert.match(body, /reloaded\.close\(\)/, 'La base dudosa se cierra sin adoptarla');
});
