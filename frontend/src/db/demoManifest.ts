import type { SqlJsStatic } from 'sql.js';
import type { SqlResultSet, SqlValue } from '../platform/platformAdapter.ts';
import { SCHEMA_SQL } from './schema.ts';
import { getDemoPresetSql, type DemoPresetId } from './demoPresets.ts';

/**
 * Ciclo de vida de los datos demo: marca de origen, lectura y borrado selectivo.
 *
 * La marca vive en la tabla `demo_manifest` (schema.ts), NO en columnas de las
 * tablas de dominio: así ningún DAO tiene que mantener un flag y lo que el
 * usuario crea después de cargar un preset jamás queda marcado. Las funciones
 * son puras sobre un handle mínimo (exec/run/getRowsModified) para que el mismo
 * código sirva en el bridge web (sql.js), en el espejo Tauri y en los DAO vía
 * PlatformAdapter.getDatabase().
 */
export interface DemoManifestDb {
  exec(sql: string, params?: SqlValue[]): SqlResultSet[];
  run(sql: string, params?: SqlValue[]): void;
  getRowsModified(): number;
}

/** Todas las tablas de datos de usuario (las mismas de getDatabaseTables()
 * salvo el propio manifiesto). El orden de esta lista es solo de captura. */
export const DEMO_DATA_TABLES: readonly string[] = [
  'learning_resource',
  'course',
  'book',
  'module',
  'lesson',
  'learning_session',
  'note',
  'flashcard',
  'concept',
  'knowledge_connection',
  'practice_work',
  'learning_goal',
  'media_asset'
];

/**
 * Orden de borrado seguro para las claves foráneas con foreign_keys=ON:
 * primero las filas cuyas anclas son SET NULL o CASCADE hacia otras filas demo
 * (sesiones, tarjetas, notas, práctica, metas, conexiones), después la cadena
 * lección → módulo → curso/libro y al final los recursos, cuyo borrado en
 * cascada ya no encuentra hijos demo vivos. concept y media_asset no tienen
 * padres; van antes de learning_resource por uniformidad.
 */
const DEMO_DELETE_ORDER: readonly string[] = [
  'learning_session',
  'flashcard',
  'note',
  'practice_work',
  'learning_goal',
  'knowledge_connection',
  'lesson',
  'module',
  'course',
  'book',
  'concept',
  'media_asset',
  'learning_resource'
];

function manifestId(tableName: string, rowId: string): string {
  return `${tableName}:${rowId}`;
}

function countRows(db: DemoManifestDb, table: string): number {
  const res = db.exec(`SELECT COUNT(*) FROM ${table}`);
  return res.length && res[0].values.length ? Number(res[0].values[0][0]) || 0 : 0;
}

/**
 * Reconstruye el manifiesto desde cero capturando los ids de TODAS las filas
 * actuales. Solo es correcto sobre una base recién construida con un preset
 * (buildFreshDatabase / resets de adapter), donde cada fila presente ES demo
 * por construcción. Nunca llamar sobre una base con datos del usuario.
 */
export function captureDemoManifest(db: DemoManifestDb): void {
  db.run('DELETE FROM demo_manifest');
  for (const table of DEMO_DATA_TABLES) {
    db.run(
      `INSERT INTO demo_manifest (id, table_name, row_id) SELECT '${table}:' || id, '${table}', id FROM ${table}`
    );
  }
}

export function readDemoManifest(db: DemoManifestDb): Map<string, string[]> {
  const manifest = new Map<string, string[]>();
  const res = db.exec('SELECT table_name, row_id FROM demo_manifest ORDER BY table_name, row_id');
  if (!res.length) return manifest;
  for (const [tableName, rowId] of res[0].values) {
    const table = String(tableName);
    const list = manifest.get(table) ?? [];
    list.push(String(rowId));
    manifest.set(table, list);
  }
  return manifest;
}

export function listDemoResourceIds(db: DemoManifestDb): string[] {
  const res = db.exec("SELECT row_id FROM demo_manifest WHERE table_name = 'learning_resource' ORDER BY row_id");
  if (!res.length) return [];
  return res[0].values.map((row) => String(row[0]));
}

export function countDemoRows(db: DemoManifestDb): number {
  return countRows(db, 'demo_manifest');
}

/** ¿Hay CUALQUIER dato (demo o del usuario) en las tablas de datos? Es la
 * condición honesta para pedir confirmación antes de un reemplazo total: la
 * versión anterior solo miraba recursos y un usuario con solo notas, tarjetas
 * o sesiones perdía su contenido sin ver la confirmación. */
export function countAllDataRows(db: DemoManifestDb): number {
  let total = 0;
  for (const table of DEMO_DATA_TABLES) total += countRows(db, table);
  return total;
}

/**
 * Borra SOLO las filas del manifiesto, en orden seguro para las FK, y limpia
 * el manifiesto. Lo creado por el usuario queda intacto; sus notas/práctica
 * ancladas a recursos demo sobreviven desvinculadas (SET NULL), igual que al
 * borrar un recurso a mano. Las conexiones del grafo creadas por el usuario
 * que apuntan a nodos demo se podan al final (misma regla que
 * graphDao.pruneDanglingConnections tras borrar un recurso): sin el nodo ya
 * no describen nada. Devuelve cuántas filas del manifiesto se borraron.
 */
export function deleteDemoDataRows(db: DemoManifestDb): number {
  const manifest = readDemoManifest(db);
  if (manifest.size === 0) return 0;

  const allDemoIds = new Set<string>();
  for (const ids of manifest.values()) {
    for (const id of ids) allDemoIds.add(id);
  }

  let removed = 0;
  db.run('BEGIN TRANSACTION;');
  try {
    for (const table of DEMO_DELETE_ORDER) {
      const ids = manifest.get(table);
      if (!ids || ids.length === 0) continue;
      for (const id of ids) {
        db.run(`DELETE FROM ${table} WHERE id = ?`, [id]);
        removed += db.getRowsModified();
      }
    }
    // Poda de conexiones colgantes hacia nodos demo ya borrados (las del
    // manifiesto ya salieron arriba; estas son las del usuario).
    if (allDemoIds.size > 0) {
      const placeholders = [...allDemoIds].map(() => '?').join(', ');
      const params = [...allDemoIds];
      db.run(
        `DELETE FROM knowledge_connection WHERE source_id IN (${placeholders}) OR target_id IN (${placeholders})`,
        [...params, ...params]
      );
    }
    db.run('DELETE FROM demo_manifest');
    db.run('COMMIT;');
  } catch (err) {
    try { db.run('ROLLBACK;'); } catch { /* ya revertida */ }
    throw err;
  }
  return removed;
}

const PRESET_IDS: readonly DemoPresetId[] = ['full', 'ai_data', 'reading'];

/**
 * Índice exacto tabla → ids de los tres presets, construido ejecutando el SQL
 * de cada preset sobre bases scratch desechables. Es la ÚNICA fuente de ids
 * demo para la retro-marca: nada de listas escritas a mano que puedan divergir
 * de los presets reales.
 */
export function buildPresetRowIdIndex(SQL: SqlJsStatic): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>();
  for (const presetId of PRESET_IDS) {
    const scratch = new SQL.Database();
    try {
      scratch.run('PRAGMA foreign_keys = ON;');
      scratch.run(SCHEMA_SQL);
      scratch.run(getDemoPresetSql(presetId));
      for (const table of DEMO_DATA_TABLES) {
        const res = scratch.exec(`SELECT id FROM ${table}`);
        if (!res.length) continue;
        const set = index.get(table) ?? new Set<string>();
        for (const row of res[0].values) set.add(String(row[0]));
        index.set(table, set);
      }
    } finally {
      try { scratch.close(); } catch { /* ya cerrada */ }
    }
  }
  return index;
}

/**
 * Retro-marca para bases que cargaron la demo ANTES de que existiera el
 * manifiesto: si el manifiesto está vacío, marca las filas presentes cuyos ids
 * pertenecen a algún preset. Un id de preset es un slug fijo del SQL de la
 * demo ('c1-react', 'b1-deepwork'…): que una fila del usuario comparta ese id
 * exacto significaría que ocupa el id de la demo, y tratarla como demo es la
 * lectura coherente. Si el manifiesto ya tiene filas no se toca nada (la marca
 * viva manda). Devuelve si insertó algo.
 */
export function backfillDemoManifest(
  db: DemoManifestDb,
  index: Map<string, Set<string>>
): boolean {
  if (countDemoRows(db) > 0) return false;
  let inserted = 0;
  for (const [table, ids] of index) {
    for (const id of ids) {
      const present = db.exec(`SELECT 1 FROM ${table} WHERE id = ?`, [id]);
      if (!present.length || !present[0].values.length) continue;
      db.run('INSERT OR IGNORE INTO demo_manifest (id, table_name, row_id) VALUES (?, ?, ?)', [
        manifestId(table, id),
        table,
        id
      ]);
      inserted += db.getRowsModified();
    }
  }
  return inserted > 0;
}
