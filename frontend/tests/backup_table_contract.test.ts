// Guardarraíl del contrato de backup: TODA tabla registrada en
// `getDatabaseTables()` declara `id TEXT PRIMARY KEY` como primera columna de
// su CREATE TABLE en SCHEMA_SQL.
//
// `validateJsonBackup()` exige una PK «id» de texto en todas las tablas del
// respaldo; una tabla nueva sin esa columna rompería la restauración en
// silencio. Hasta ahora el contrato se sostenía revisando schema.ts a mano;
// este test lo verifica contra el DDL evaluado (los builders de
// learning_session y practice_work ya van interpolados en SCHEMA_SQL).
import test from 'node:test';
import assert from 'node:assert/strict';

import { SCHEMA_SQL } from '../src/db/schema.ts';
import { getDatabaseTables } from '../src/db/exportImport.ts';
import { DEMO_DATA_TABLES } from '../src/db/demoManifest.ts';

function createTableBlock(table: string): string | null {
  const marker = `CREATE TABLE IF NOT EXISTS ${table} (`;
  const start = SCHEMA_SQL.indexOf(marker);
  if (start === -1) return null;
  const rest = SCHEMA_SQL.slice(start + marker.length);
  const end = rest.indexOf('\n);');
  return end === -1 ? rest : rest.slice(0, end);
}

test('backup contract: every registered table exists in SCHEMA_SQL with a text id primary key', () => {
  const tables = getDatabaseTables();
  assert.ok(tables.length > 0, 'getDatabaseTables() no debe estar vacío');
  for (const table of tables) {
    const block = createTableBlock(table);
    assert.ok(block !== null, `${table}: registrada en getDatabaseTables() pero sin CREATE TABLE en SCHEMA_SQL`);
    const firstColumn = block.trimStart();
    assert.ok(
      firstColumn.startsWith('id TEXT PRIMARY KEY'),
      `${table}: la primera columna debe ser «id TEXT PRIMARY KEY», encontrado: ${firstColumn.slice(0, 60)}`
    );
  }
});

test('backup contract: DEMO_DATA_TABLES is getDatabaseTables() minus the manifest itself', () => {
  // Una sola fuente (DATABASE_TABLES en db/schema.ts): la lista demo y la del
  // respaldo no pueden divergir; antes eran dos literales mantenidos a mano.
  assert.deepEqual(
    [...DEMO_DATA_TABLES],
    getDatabaseTables().filter((table) => table !== 'demo_manifest')
  );
});

test('backup contract: SCHEMA_SQL creates no table missing from getDatabaseTables()', () => {
  const registered = new Set(getDatabaseTables());
  const created = [...SCHEMA_SQL.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(/g)].map((m) => m[1]);
  assert.ok(created.length > 0, 'SCHEMA_SQL debe crear al menos una tabla');
  for (const table of created) {
    assert.ok(
      registered.has(table),
      `${table}: creada en SCHEMA_SQL pero ausente de getDatabaseTables() (quedaría fuera del backup)`
    );
  }
});
