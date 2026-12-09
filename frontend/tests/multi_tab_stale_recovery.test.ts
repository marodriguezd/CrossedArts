import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dbBridge } from '../src/db/sqliteBridge.ts';
import {
  generateJsonBackup,
  generateStaleBackupJson,
  getDatabaseTables
} from '../src/db/exportImport.ts';
import {
  isStaleError,
  runWithStaleRetry,
  shouldResetStaleDismissal,
  shouldShowStaleBanner
} from '../src/services/staleTabRecovery.ts';

// ===========================================================================
// Punto 2 de la auditoría (I1/I2): multi-pestaña, edición perdedora.
//
//   - La pestaña que pierde el CAS ya no pierde su edición en silencio:
//     el bridge la marca (`hasUnsavedStaleEdit`), `App.tsx` muestra un
//     banner global con "Recargar" y "Guardar copia de seguridad", y la
//     copia se genera desde la BD en memoria aunque esté obsoleta.
//   - La navegación (`handleOpenLesson`, `handleOpenResource`,
//     `handleSelectCourse`, `handleStudyLesson`) reintenta una vez tras
//     refrescar ante un rechazo obsoleto, y avisa en vez de quedarse muda.
//
// Cobertura real (BD en Node, lógica pura) + inspección de fuente para el
// cableado del componente, que no se puede renderizar en este runner.
// ===========================================================================

// ---------------------------------------------------------------------------
// (a) generateStaleBackupJson(): volcado completo con BD, null sin BD.
// ---------------------------------------------------------------------------
// ESTE TEST VA PRIMERO A PROPÓSITO: los tests de un fichero corren en orden
// y ningún otro test de este fichero ha inicializado el bridge todavía, así
// que `getDatabaseForRecovery()` es null aquí. Si se reordena, el caso
// "sin BD" deja de ser real.

test('2.1 generateStaleBackupJson() es null cuando no hay base de datos', () => {
  assert.equal(dbBridge.getDatabaseForRecovery(), null, 'Sin init no hay BD en memoria');
  assert.equal(generateStaleBackupJson(), null, 'Sin BD no hay nada que respaldar');
});

test('2.2 generateStaleBackupJson() vuelca las mismas tablas que el backup normal', async () => {
  await dbBridge.init();
  const stale = generateStaleBackupJson();
  assert.ok(stale, 'Con la BD inicializada el volcado existe');

  const tables = getDatabaseTables();
  for (const table of tables) {
    assert.ok(table in stale, `La tabla ${table} está en el volcado`);
    assert.ok(Array.isArray(stale[table]), `La tabla ${table} es una lista`);
  }
  assert.ok(stale.learning_resource.length >= 6, 'Vuelca los recursos de la demo');
  assert.ok(stale.course.length >= 3, 'Vuelca los cursos de la demo');
  assert.ok(stale.flashcard.length >= 4, 'Vuelca las flashcards de la demo');

  // Mismo contenido que el backup normal: el helper de volcado es compartido.
  const normal = generateJsonBackup();
  for (const table of tables) {
    assert.deepEqual(stale[table], normal[table], `La tabla ${table} coincide con generateJsonBackup()`);
  }
  assert.equal(stale.__meta.format, 'crossedarts-json-backup');
  assert.equal(stale.__meta.version, normal.__meta.version);
});

test('2.3 getDatabaseForRecovery() devuelve la BD en memoria sin lanzar, aunque esté obsoleta', () => {
  // Fresca: es exactamente la misma instancia que getDatabase().
  assert.equal(dbBridge.getDatabaseForRecovery(), dbBridge.getDatabase());
});

test('2.4 El reporte incluye hasUnsavedStaleEdit en false tras persistir con éxito', async () => {
  await dbBridge.persist();
  const report = dbBridge.getStorageReport();
  assert.equal(report.hasUnsavedStaleEdit, false, 'Sin conflicto no hay edición sin guardar');
  assert.equal(report.state, 'persisted');
});

// ---------------------------------------------------------------------------
// (b) Decisión del banner (lógica pura).
// ---------------------------------------------------------------------------

test('2.5 El banner se muestra solo en estado stale y solo si no se descartó', () => {
  assert.equal(
    shouldShowStaleBanner({ state: 'stale-other-tab' }, false),
    true,
    'Episodio obsoleto sin descartar: banner visible'
  );
  assert.equal(
    shouldShowStaleBanner({ state: 'stale-other-tab' }, true),
    false,
    'Descartado en este episodio: banner oculto'
  );
  assert.equal(shouldShowStaleBanner({ state: 'ready' }, false), false, 'Fresco: sin banner');
  assert.equal(shouldShowStaleBanner({ state: 'persisted' }, false), false, 'Persistido: sin banner');
  assert.equal(shouldShowStaleBanner({ state: 'loading' }, false), false, 'Cargando: sin banner');
});

test('2.6 Al salir del estado obsoleto se olvida el descarte: el próximo episodio reaparece', () => {
  assert.equal(shouldResetStaleDismissal('ready'), true, 'Fresco: el descarte se olvida');
  assert.equal(shouldResetStaleDismissal('persisted'), true, 'Persistido: el descarte se olvida');
  assert.equal(
    shouldResetStaleDismissal('stale-other-tab'),
    false,
    'Obsoleto: el descarte sigue vigente en este episodio'
  );
});

// ---------------------------------------------------------------------------
// (c) Reintento de navegación (lógica pura).
// ---------------------------------------------------------------------------

test('2.7 isStaleError reconoce todas las formas del rechazo obsoleto', () => {
  const staleCode = new Error('x') as Error & { code: string };
  staleCode.code = 'stale-other-tab';
  assert.equal(isStaleError(staleCode), true, 'code stale-other-tab');

  assert.equal(
    isStaleError({ failure: { code: 'stale-other-tab' }, message: 'Otra pestaña...' }),
    true,
    'failure.code de DatabaseInitializationError'
  );

  const staleWrite = new Error('Another tab saved a newer version') as Error & { name: string };
  staleWrite.name = 'StaleWriteError';
  assert.equal(isStaleError(staleWrite), true, 'name StaleWriteError');

  assert.equal(isStaleError(new Error('stale-other-tab')), true, 'mensaje con el marcador');
  assert.equal(
    isStaleError(new Error('La pestaña está stale')),
    true,
    'mensaje con "stale"'
  );
  assert.equal(
    isStaleError(new Error('Otra pestaña guardó una versión más nueva')),
    true,
    'mensaje traducido con "otra pestaña"'
  );
});

test('2.8 isStaleError NO confunde otros fallos con obsolescencia', () => {
  assert.equal(isStaleError(new Error('no such table: lesson')), false, 'Error de esquema');
  assert.equal(isStaleError(new Error('Database not initialized')), false, 'BD sin inicializar');
  assert.equal(isStaleError(new Error('NetworkError')), false, 'Error de red');
  assert.equal(isStaleError(null), false, 'null');
  assert.equal(isStaleError(undefined), false, 'undefined');
  assert.equal(isStaleError('stale-other-tab'), false, 'Un string no es un error');
  assert.equal(isStaleError({ code: 'unknown' }), false, 'Otro código');
});

test('2.9 runWithStaleRetry: éxito a la primera, sin refrescar', async () => {
  let refreshes = 0;
  const value = await runWithStaleRetry(
    async () => 'curso-1',
    async () => { refreshes += 1; }
  );
  assert.equal(value, 'curso-1');
  assert.equal(refreshes, 0, 'Sin fallo no hay refresco');
});

test('2.10 runWithStaleRetry: rechazo obsoleto -> refresca y reintenta UNA vez', async () => {
  let attempts = 0;
  let refreshes = 0;
  const stale = new Error('x') as Error & { code: string };
  stale.code = 'stale-other-tab';

  const value = await runWithStaleRetry(
    async () => {
      attempts += 1;
      if (attempts === 1) throw stale;
      return 'lección-1';
    },
    async () => { refreshes += 1; }
  );
  assert.equal(value, 'lección-1', 'El reintento tras refrescar navega');
  assert.equal(attempts, 2, 'Exactamente dos intentos');
  assert.equal(refreshes, 1, 'Exactamente un refresco');
});

test('2.11 runWithStaleRetry: si el reintento vuelve a fallar, el error sale (sin bucle)', async () => {
  let attempts = 0;
  let refreshes = 0;
  const stale = new Error('x') as Error & { code: string };
  stale.code = 'stale-other-tab';

  await assert.rejects(
    runWithStaleRetry(
      async () => {
        attempts += 1;
        throw stale;
      },
      async () => { refreshes += 1; }
    ),
    /x/
  );
  assert.equal(attempts, 2, 'No hay tercer intento');
  assert.equal(refreshes, 1, 'No hay segundo refresco');
});

test('2.12 runWithStaleRetry: otro error NO refresca ni reintenta', async () => {
  let attempts = 0;
  let refreshes = 0;
  await assert.rejects(
    runWithStaleRetry(
      async () => {
        attempts += 1;
        throw new Error('no such table: lesson');
      },
      async () => { refreshes += 1; }
    ),
    /no such table/
  );
  assert.equal(attempts, 1, 'Un error no obsoleto no se reintenta');
  assert.equal(refreshes, 0, 'Un error no obsoleto no refresca');
});

// ---------------------------------------------------------------------------
// (d) Cableado (inspección de fuente, patrón de multi_tab_cas.test.ts B.7):
// el componente no se renderiza en este runner, así que se verifica que
// App.tsx, el bridge y exportImport contengan el cableado exigido.
// ---------------------------------------------------------------------------

test('2.13 App.tsx se suscribe a subscribeStorage() y muestra el banner global', () => {
  const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

  // Routed through the platform adapter since step 1, routing phase
  // (App.tsx no longer imports dbBridge).
  assert.match(source, /platformAdapter\.subscribeStorage\(/, 'App se suscribe al reporte de almacenamiento');
  assert.match(source, /role="alert"/, 'El banner es una alerta');
  assert.match(source, /t\('app\.staleBanner'\)/, 'El texto del banner sale de i18n');
  assert.match(source, /hasUnsavedStaleEdit/, 'El banner distingue la edición sin guardar');
  assert.match(source, /t\('app\.staleReload'\)/, 'Botón Recargar con texto i18n');
  assert.match(source, /t\('app\.staleBackup'\)/, 'Botón de copia de seguridad con texto i18n');
  assert.match(source, /min-h-\[44px\]/, 'Botones con altura táctil mínima de 44px');
  assert.match(source, /generateStaleBackupJson\(\)/, 'La copia usa el volcado obsoleto');
  assert.match(source, /downloadJsonFile\(/, 'La copia se descarga con downloadJsonFile');
  assert.match(source, /setStaleBannerDismissed\(true\)/, 'El banner se puede descartar');
  assert.match(source, /shouldResetStaleDismissal/, 'El descarte se olvida al salir del estado obsoleto');
});

test('2.14 Los manejadores de navegación reintentan ante stale y avisan si no', () => {
  const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

  for (const handler of ['handleOpenLesson', 'handleOpenResource', 'handleSelectCourse', 'handleStudyLesson']) {
    const start = source.indexOf(`const ${handler} = async`);
    assert.ok(start >= 0, `${handler} existe`);
    const body = source.slice(start, source.indexOf('\n  };', start));
    assert.match(body, /runWithStaleRetry/, `${handler} reintenta ante un rechazo obsoleto`);
    assert.match(body, /showStaleNavNotice|setAppNotice/, `${handler} avisa en vez de quedarse en silencio`);
  }
  assert.match(source, /ensureFresh\(\)/, 'El reintento / la recarga pasan por ensureFresh()');
  assert.match(source, /refreshAfterStale/, 'El reintento refresca con ensureFresh + refreshData');
});

test('2.15 El bridge marca la edición perdedora y la limpia al persistir o recargar', () => {
  const source = readFileSync(new URL('../src/db/sqliteBridge.ts', import.meta.url), 'utf8');
  // StorageStatusReport lives in the platform interface since step 1 of
  // the data abstraction (platform/platformAdapter.ts); the bridge only
  // re-exports it.
  const platformSource = readFileSync(new URL('../src/platform/platformAdapter.ts', import.meta.url), 'utf8');

  assert.match(source, /getDatabaseForRecovery\(\): Database \| null/, 'Existe el acceso de recuperación');
  assert.match(
    source,
    /hasUnsavedStaleEdit = true/,
    'El catch de StaleWriteError marca la edición sin guardar'
  );
  assert.match(
    platformSource,
    /hasUnsavedStaleEdit: boolean/,
    'El flag se expone en StorageStatusReport'
  );
  // Limpieza en los dos caminos: persist con éxito y recarga del ganador.
  const clears = source.match(/hasUnsavedStaleEdit = false/g) ?? [];
  assert.ok(clears.length >= 2, `El flag se limpia al persistir y al recargar (${clears.length} sitios)`);
});

test('2.16 generateStaleBackupJson() usa la BD de recuperación y el volcado compartido', () => {
  const source = readFileSync(new URL('../src/db/exportImport.ts', import.meta.url), 'utf8');

  assert.match(source, /getDatabaseForRecovery\(\)/, 'El volcado obsoleto lee la BD de recuperación');
  assert.match(source, /function dumpDatabaseTables/, 'El volcado es un helper compartido');
  assert.match(
    source,
    /export function generateStaleBackupJson\(\): Record<string, any> \| null/,
    'Devuelve el volcado o null sin BD'
  );
  // Routed through the platform adapter since step 1, routing phase
  // (exportImport.ts no longer imports dbBridge).
  assert.match(
    source,
    /export function generateJsonBackup\(\): Record<string, any> \{\s*\n\s*return dumpDatabaseTables\(platformAdapter\.getDatabase\(\)\);/,
    'El backup normal sigue usando getDatabase() a través del mismo helper'
  );
});
