import { platformAdapter, type DatabaseHandle } from '../platform/index.ts';
import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';
import {
  resolveStudySessionScope,
  STUDY_SESSION_SCOPES,
  type StudySessionScope
} from '../services/sessionScope.ts';
import {
  advancedFlashcardFields,
  MERGE_TABLE_ORDER,
  planMergeBackup,
  type MergeExecutionResult,
  type MergeMode,
  type MergePlan
} from '../services/mergeImport.ts';
import { SESSION_ENDED_AT_BACKFILL_SQL } from './dao/sessionQueries.ts';

export type { MergeExecutionResult, MergeMode, MergePlan };

// Compatibilidad: la clave vive en el objeto reservado __meta, aceptado presente o ausente;
// los backups viejos sin él importan igual.
export const JSON_BACKUP_FORMAT_VERSION = 2;
const META_KEY = '__meta';
export const EMBEDDINGS_SECTION_KEY = 'embeddings';
// Techo comprobado ANTES de JSON.parse: parsear cientos de MB en el hilo principal
// congelaba la pestaña sin explicación.
export const JSON_BACKUP_MAX_BYTES = 50 * 1024 * 1024;

// Desde este tamaño el export se escribe minificado: la indentación infla un backup con
// media ~15% y la legibilidad ya no compensa.
const LARGE_PAYLOAD_CHARS = 20 * 1024 * 1024;

export function getDatabaseTables(): string[] {
  return [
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
}

// Columnas reales desde PRAGMA table_info, no una lista hardcodeada: la validación no
// puede divergir del esquema ni aceptar columnas inventadas.
function getTableColumns(db: any, table: string): Set<string> {
  const res = db.exec(`PRAGMA table_info(${table})`);
  if (!res.length || !res[0].values.length) return new Set();
  return new Set(res[0].values.map((row: any[]) => String(row[1])));
}

type ColumnKind = 'text' | 'integer' | 'number' | 'boolean';

interface ColumnRule {
  name: string;
  notNull: boolean;
  hasDefault: boolean;
  kind: ColumnKind;
}

// SQLite los declara DATETIME (afinidad NUMERIC) pero la app escribe texto ISO: validan como texto.
const DATETIME_COLUMNS = new Set([
  'created_at', 'updated_at', 'started_at', 'ended_at', 'due_date',
  'last_reviewed', 'completed_at', 'target_date'
]);

function columnKind(name: string, declaredType: string): ColumnKind {
  if (DATETIME_COLUMNS.has(name)) return 'text';
  const type = (declaredType || '').toUpperCase();
  if (type === 'BOOLEAN') return 'boolean';
  if (type.includes('INT')) return 'integer';
  if (type.includes('REAL') || type.includes('FLOA') || type.includes('DOUB')) return 'number';
  return 'text';
}

// Ojo: un TEXT PRIMARY KEY reporta notnull=0 aunque no pueda ser NULL; el id va por su
// chequeo propio más abajo.
function getTableColumnRules(db: any, table: string): ColumnRule[] {
  const res = db.exec(`PRAGMA table_info(${table})`);
  if (!res.length || !res[0].values.length) return [];
  return res[0].values.map((row: any[]) => ({
    name: String(row[1]),
    notNull: row[3] === 1,
    hasDefault: row[4] !== null && row[4] !== undefined,
    kind: columnKind(String(row[1]), String(row[2] ?? ''))
  }));
}

function expectedKindLabel(kind: ColumnKind, lang: LanguageCode): string {
  switch (kind) {
    case 'integer': return translateKey(lang, 'backup.type.integer');
    case 'number': return translateKey(lang, 'backup.type.number');
    case 'boolean': return translateKey(lang, 'backup.type.boolean');
    default: return translateKey(lang, 'backup.type.text');
  }
}

function valueMatchesKind(value: unknown, kind: ColumnKind): boolean {
  switch (kind) {
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'number' || typeof value === 'boolean';
    default:
      return typeof value === 'string';
  }
}

export interface EmbeddingsBackupSection {
  format: 'crossedarts-embeddings';
  modelId: string;
  pipelineVersion: string;
  dimensions: number;
  entries: Array<{
    chunkId: string;
    contentHash: string;
    vector: number[];
    substantive?: boolean;
    resourceId?: string;
    lessonId?: string;
    sourceType?: string;
    sourceId?: string;
    title?: string;
  }>;
}

// La caché de vectores es derivada: sección OPCIONAL del backup. Sin ella el restore es
// válido y los vectores se reconstruyen en la siguiente indexación; incluirla hace
// instantáneo un restore en el mismo navegador. Una exportación de caché nunca bloquea el backup.
export async function buildEmbeddingsExport(
  modelId: string,
  pipelineVersion: string
): Promise<EmbeddingsBackupSection | null> {
  try {
    const { embeddingCache, expectedDimensionsForModel } = await import('../lib/localEmbeddings/cache.ts');
    const entries = await embeddingCache.getAllEntriesForModel(modelId, pipelineVersion);
    if (entries.length === 0) return null;
    return {
      format: 'crossedarts-embeddings',
      modelId,
      pipelineVersion,
      dimensions: expectedDimensionsForModel(modelId) ?? entries[0].vector.length,
      entries: entries.map((entry) => ({
        chunkId: entry.chunkId,
        contentHash: entry.contentHash,
        vector: entry.vector,
        substantive: entry.substantive === true,
        resourceId: entry.resourceId,
        lessonId: entry.lessonId,
        sourceType: entry.sourceType,
        title: entry.title
      }))
    };
  } catch {
    return null;
  }
}

// Implementación única del volcado: el backup normal (getDatabase, con guarda stale) y el
// stale (getDatabaseForRecovery) no pueden divergir.
function dumpDatabaseTables(db: DatabaseHandle): Record<string, any> {
  const tables = getDatabaseTables();
  const dump: Record<string, any> = {
    [META_KEY]: {
      format: 'crossedarts-json-backup',
      version: JSON_BACKUP_FORMAT_VERSION,
      exportedAt: new Date().toISOString()
    }
  };

  for (const table of tables) {
    const res = db.exec(`SELECT * FROM ${table}`);
    if (res.length) {
      const columns = res[0].columns;
      dump[table] = res[0].values.map(vals => {
        const row: Record<string, any> = {};
        columns.forEach((col, idx) => { row[col] = vals[idx]; });
        return row;
      });
    } else {
      dump[table] = [];
    }
  }

  return dump;
}

export function generateJsonBackup(): Record<string, any> {
  return dumpDatabaseTables(platformAdapter.getDatabase());
}

export function generateStaleBackupJson(): Record<string, any> | null {
  const db = platformAdapter.getDatabaseForRecovery();
  if (!db) return null;
  return dumpDatabaseTables(db);
}

export async function generateJsonBackupWithEmbeddings(
  options: { includeEmbeddings?: boolean } = {}
): Promise<Record<string, any>> {
  const dump = generateJsonBackup();
  if (options.includeEmbeddings === false) return dump;

  const { EMBEDDING_PIPELINE_VERSION } = await import('../lib/localEmbeddings/cache.ts');
  const { localEmbeddingEngine } = await import('../lib/localEmbeddings/engine.ts');
  const modelId = localEmbeddingEngine.getLoadedModelId() || (await resolveActiveEmbeddingModelId());
  const section = await buildEmbeddingsExport(modelId, EMBEDDING_PIPELINE_VERSION);
  if (section) dump[EMBEDDINGS_SECTION_KEY] = section;
  return dump;
}

// Una entrada incoherente se descarta con aviso; nunca aborta el restore de la base.
export function validateEmbeddingsSection(
  section: unknown,
  lang: LanguageCode = 'es'
): { valid: boolean; error?: string; section?: EmbeddingsBackupSection; dropped: number } {
  if (section === undefined) return { valid: true, dropped: 0 };
  if (section === null || typeof section !== 'object' || Array.isArray(section)) {
    return { valid: false, error: translateKey(lang, 'backup.err.badEmbeddings'), dropped: 0 };
  }

  const raw = section as Record<string, unknown>;
  if (raw.format !== 'crossedarts-embeddings') {
    return { valid: false, error: translateKey(lang, 'backup.err.badEmbeddings'), dropped: 0 };
  }
  if (typeof raw.modelId !== 'string' || !raw.modelId) {
    return { valid: false, error: translateKey(lang, 'backup.err.badEmbeddings'), dropped: 0 };
  }
  if (typeof raw.pipelineVersion !== 'string' || !raw.pipelineVersion) {
    return { valid: false, error: translateKey(lang, 'backup.err.badEmbeddings'), dropped: 0 };
  }
  if (typeof raw.dimensions !== 'number' || !Number.isFinite(raw.dimensions) || raw.dimensions <= 0) {
    return { valid: false, error: translateKey(lang, 'backup.err.badEmbeddings'), dropped: 0 };
  }
  if (!Array.isArray(raw.entries)) {
    return { valid: false, error: translateKey(lang, 'backup.err.badEmbeddings'), dropped: 0 };
  }

  const dimensions = raw.dimensions;
  const entries: EmbeddingsBackupSection['entries'] = [];
  let dropped = 0;

  for (const candidate of raw.entries) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      dropped += 1;
      continue;
    }
    const entry = candidate as Record<string, unknown>;
    const chunkId = entry.chunkId;
    const contentHash = entry.contentHash;
    const vector = entry.vector;

    if (typeof chunkId !== 'string' || !chunkId) { dropped += 1; continue; }
    if (typeof contentHash !== 'string' || !contentHash) { dropped += 1; continue; }
    if (!Array.isArray(vector) || vector.length !== dimensions) { dropped += 1; continue; }
    if (!vector.every((value) => typeof value === 'number' && Number.isFinite(value))) {
      dropped += 1;
      continue;
    }

    entries.push({
      chunkId,
      contentHash,
      vector: vector as number[],
      substantive: entry.substantive === true,
      resourceId: typeof entry.resourceId === 'string' ? entry.resourceId : undefined,
      lessonId: typeof entry.lessonId === 'string' ? entry.lessonId : undefined,
      sourceType: typeof entry.sourceType === 'string' ? entry.sourceType : undefined,
      sourceId: typeof entry.sourceId === 'string' ? entry.sourceId : undefined,
      title: typeof entry.title === 'string' ? entry.title : undefined
    });
  }

  return {
    valid: true,
    dropped,
    section: {
      format: 'crossedarts-embeddings',
      modelId: raw.modelId as string,
      pipelineVersion: raw.pipelineVersion as string,
      dimensions,
      entries
    }
  };
}

async function resolveActiveEmbeddingModelId(): Promise<string> {
  const { getStoredEmbeddingModelId } = await import('../services/embeddingModelPreference.ts');
  const { DEFAULT_EMBEDDING_MODEL_ID } = await import('../lib/localEmbeddings/registry.ts');
  return getStoredEmbeddingModelId() || DEFAULT_EMBEDDING_MODEL_ID;
}

// Se restaura bajo el modelo/pipeline EN EJECUCIÓN, nunca el de la sección: un vector de
// otro modelo no debe hacerse pasar por el activo.
export async function importEmbeddingsSection(
  section: EmbeddingsBackupSection,
  active: { modelId: string; pipelineVersion: string }
): Promise<{ imported: number; skipped: number }> {
  if (section.modelId !== active.modelId || section.pipelineVersion !== active.pipelineVersion) {
    return { imported: 0, skipped: section.entries.length };
  }

  const { embeddingCache } = await import('../lib/localEmbeddings/cache.ts');

  const imported = await embeddingCache.setEntries(
    section.entries.map((entry) => ({
      chunkId: entry.chunkId,
      sourceType: entry.sourceType || 'note',
      sourceId: entry.sourceId || entry.chunkId,
      title: entry.title || '',
      text: '',
      contentHash: entry.contentHash,
      modelId: section.modelId,
      pipelineVersion: section.pipelineVersion,
      dimensions: entry.vector.length,
      vector: entry.vector,
      updatedAt: Date.now(),
      substantive: entry.substantive === true,
      resourceId: entry.resourceId,
      lessonId: entry.lessonId
    }))
  );

  return { imported, skipped: section.entries.length - imported };
}

export interface BackupValidationResult {
  valid: boolean;
  error?: string;
  embeddings?: { section?: EmbeddingsBackupSection; dropped: number };
}

// Validación TOTAL previa a cualquier escritura: antes, importar empezaba a
// borrar/insertar y solo entonces descubría el payload inválido, dejando datos a medias.
export function validateJsonBackup(data: unknown, lang: LanguageCode = 'es'): BackupValidationResult {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return { valid: false, error: translateKey(lang, 'backup.err.badFormat') };
  }

  const payload = data as Record<string, unknown>;
  const db = platformAdapter.getDatabase();

  const known = new Set<string>([...getDatabaseTables(), META_KEY, EMBEDDINGS_SECTION_KEY]);
  const unknownKeys = Object.keys(payload).filter(key => !known.has(key));
  if (unknownKeys.length > 0) {
    return {
      valid: false,
      error: `El respaldo contiene tablas desconocidas (${unknownKeys.join(', ')}). Solo se admiten las tablas de CrossedArts.`
    };
  }

  const meta = payload[META_KEY];
  if (meta !== undefined) {
    if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) {
      return { valid: false, error: translateKey(lang, 'backup.err.badMeta') };
    }
    const version = (meta as Record<string, unknown>).version;
    if (version !== undefined && (typeof version !== 'number' || !Number.isFinite(version))) {
      return { valid: false, error: translateKey(lang, 'backup.err.badVersion') };
    }
    if (typeof version === 'number' && version > JSON_BACKUP_FORMAT_VERSION) {
      return {
        valid: false,
        error: `El respaldo fue creado con una versión más moderna de CrossedArts (${version}). Actualiza la aplicación antes de restaurarlo.`
      };
    }
  }

  const embeddingsCheck = validateEmbeddingsSection(payload[EMBEDDINGS_SECTION_KEY], lang);
  if (!embeddingsCheck.valid) {
    return { valid: false, error: embeddingsCheck.error };
  }

  for (const table of getDatabaseTables()) {
    const rows = payload[table];
    if (rows === undefined) continue; // Absent table: not an error (see I2 below).
    if (!Array.isArray(rows)) {
      return { valid: false, error: `La tabla "${table}" del respaldo debería ser una lista de registros y no es válida.` };
    }

    const allowed = getTableColumns(db, table);
    if (allowed.size === 0) {
      return { valid: false, error: `La tabla "${table}" no existe en la base de datos actual: el respaldo no es compatible.` };
    }
    const rules = getTableColumnRules(db, table);
    const seenIds = new Set<string>();

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] as Record<string, unknown>;
      const rowNo = i + 1;
      if (row === null || typeof row !== 'object' || Array.isArray(row)) {
        return { valid: false, error: `El registro ${rowNo} de la tabla "${table}" no es un objeto válido.` };
      }
      const rowKeys = Object.keys(row);
      const unknownColumns = rowKeys.filter(col => !allowed.has(col));
      if (unknownColumns.length > 0) {
        return {
          valid: false,
          error: `El registro ${rowNo} de la tabla "${table}" contiene columnas que no existen en el esquema actual (${unknownColumns.join(', ')}).`
        };
      }
      if (typeof row.id !== 'string' || row.id === '') {
        return { valid: false, error: `El registro ${rowNo} de la tabla "${table}" no contiene una clave primaria "id" válida.` };
      }
      if (seenIds.has(row.id)) {
        return {
          valid: false,
          error: translateKey(lang, 'backup.err.dupId', { table, id: row.id, row: rowNo })
        };
      }
      seenIds.add(row.id);

      for (const rule of rules) {
        const value = row[rule.name];
        if (value === undefined) {
          if (rule.notNull && !rule.hasDefault) {
            return {
              valid: false,
              error: translateKey(lang, 'backup.err.missingField', { table, row: rowNo, column: rule.name })
            };
          }
          continue;
        }
        if (value === null) {
          if (rule.notNull) {
            return {
              valid: false,
              error: translateKey(lang, 'backup.err.nullField', { table, row: rowNo, column: rule.name })
            };
          }
          continue;
        }
        if (!valueMatchesKind(value, rule.kind)) {
          return {
            valid: false,
            error: translateKey(lang, 'backup.err.badType', {
              table, row: rowNo, column: rule.name, expected: expectedKindLabel(rule.kind, lang)
            })
          };
        }
      }

      if (table === 'learning_session') {
        const scope = row.scope;
        if (scope !== undefined && scope !== null && !STUDY_SESSION_SCOPES.includes(scope as StudySessionScope)) {
          return {
            valid: false,
            error: translateKey(lang, 'backup.err.badEnum', {
              table, row: rowNo, column: 'scope',
              value: String(scope), allowed: STUDY_SESSION_SCOPES.join(', ')
            })
          };
        }
      }
    }
  }

  return { valid: true, embeddings: { section: embeddingsCheck.section, dropped: embeddingsCheck.dropped } };
}

// Un backup sin scope, insertado tal cual, aplicaría el default global a filas con anclas
// y el chequeo de integridad rechazaría todo el restore: derivarlo aquí con la regla canónica.
function normalizeRestoredRow(table: string, row: Record<string, any>): Record<string, any> {
  if (table !== 'learning_session') return row;
  const scope = row.scope;
  const isUsableScope = typeof scope === 'string' && STUDY_SESSION_SCOPES.includes(scope as StudySessionScope);
  if (isUsableScope) return row;
  return {
    ...row,
    scope: resolveStudySessionScope({ resourceId: row.resource_id, lessonId: row.lesson_id })
  };
}

// Longitud UTF-8 exacta sin construir la copia codificada (un backup puede pesar decenas
// de MB). Un surrogate solitario cuenta como su carácter de reemplazo (3 bytes), como el encoder.
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

// El techo de tamaño se aplica ANTES de parsear (ver JSON_BACKUP_MAX_BYTES).
export function parseJsonBackupText(text: string, lang: LanguageCode = 'es'): Record<string, any[]> {
  const bytes = utf8ByteLength(text);
  if (bytes > JSON_BACKUP_MAX_BYTES) {
    throw new Error(translateKey(lang, 'backup.err.tooBig'));
  }
  try {
    return JSON.parse(text) as Record<string, any[]>;
  } catch {
    throw new Error(translateKey(lang, 'backup.err.badFormat'));
  }
}

// Reemplazo TOTAL (decidido, I2): se vacían TODAS las tablas canónicas, también las
// ausentes del payload, o el mismo backup restauraría resultados distintos según lo que
// ya hubiera local. Lo parcial es tarea de los modos merge. Límite honesto: filas que
// referencian una tabla omitida fallan el foreign_key_check y revierten en voz alta,
// nunca mezclan en silencio.
export async function importJsonBackup(
  data: Record<string, any[]>,
  lang: LanguageCode = 'es'
): Promise<{ clearedTables: string[] }> {
  const validation = validateJsonBackup(data, lang);
  if (!validation.valid) {
    throw new Error(validation.error || translateKey(lang, 'backup.err.invalidFile'));
  }

  const db = platformAdapter.getDatabase();
  const tables = getDatabaseTables();
  const clearedTables: string[] = [];

  db.run('PRAGMA foreign_keys = OFF;');
  db.run('BEGIN TRANSACTION;');

  try {
    for (const table of tables) {
      const rows = data[table];
      if (!rows || !Array.isArray(rows)) {
        const before = db.exec(`SELECT COUNT(*) FROM ${table}`)[0]?.values[0][0] as number;
        if (before > 0) clearedTables.push(table);
        db.run(`DELETE FROM ${table};`);
        continue;
      }
      db.run(`DELETE FROM ${table};`);

      for (const row of rows) {
        const normalized = normalizeRestoredRow(table, row);
        const keys = Object.keys(normalized);
        if (keys.length === 0) continue;
        const cols = keys.join(', ');
        const placeholders = keys.map(() => '?').join(', ');
        const values = keys.map(k => normalized[k]);
        db.run(`INSERT INTO ${table} (${cols}) VALUES (${placeholders});`, values);
      }
    }
    // Sin esto, un backup previo a ended_at reintroduciría completed sin sello y el
    // predicado canónico de estudio las perdería. Dentro de la misma transacción.
    db.run(SESSION_ENDED_AT_BACKFILL_SQL);
    const foreignKeyViolations = db.exec('PRAGMA foreign_key_check;');
    if (foreignKeyViolations.length && foreignKeyViolations[0].values.length > 0) {
      throw new Error(translateKey(lang, 'backup.err.unsafeRef'));
    }
    db.run('COMMIT;');
  } catch (err) {
    try { db.run('ROLLBACK;'); } catch { /* defensive rollback */ }
    throw err;
  } finally {
    // SQLite ignora PRAGMA foreign_keys dentro de una transacción: reafirmarlo fuera, tras
    // COMMIT o ROLLBACK, o la conexión queda sin integridad referencial.
    db.run('PRAGMA foreign_keys = ON;');
  }
  await platformAdapter.persist();

  const embeddingsCheck = validation.embeddings;
  if (embeddingsCheck?.section) {
    try {
      const { EMBEDDING_PIPELINE_VERSION } = await import('../lib/localEmbeddings/cache.ts');
      const { localEmbeddingEngine } = await import('../lib/localEmbeddings/engine.ts');
      const activeModelId = localEmbeddingEngine.getLoadedModelId() || (await resolveActiveEmbeddingModelId());
      const result = await importEmbeddingsSection(embeddingsCheck.section, {
        modelId: activeModelId,
        pipelineVersion: EMBEDDING_PIPELINE_VERSION
      });
      if (embeddingsCheck.dropped > 0 || result.skipped > 0) {
        console.warn(
          `Caché de embeddings restaurada parcialmente: ${result.imported} vectores importados, ` +
          `${embeddingsCheck.dropped + result.skipped} descartados.`
        );
      }
    } catch (err) {
      console.warn('El respaldo se restauró, pero la caché de embeddings no pudo importarse:', err);
    }
  }

  return { clearedTables };
}

function readLocalBackup(): Record<string, any[]> {
  const db = platformAdapter.getDatabase();
  const dump: Record<string, any[]> = {};
  for (const table of getDatabaseTables()) {
    const res = db.exec(`SELECT * FROM ${table}`);
    if (!res.length) {
      dump[table] = [];
      continue;
    }
    const columns = res[0].columns;
    dump[table] = res[0].values.map((vals) => {
      const row: Record<string, any> = {};
      columns.forEach((col, idx) => {
        row[col] = vals[idx];
      });
      return row;
    });
  }
  return dump;
}

export interface MergeImportOptions {
  mode?: MergeMode;
  copyConflicts?: boolean;
  lang?: LanguageCode;
}

// Ruta aditiva (el replace-all queda intacto): validateJsonBackup() ANTES de escribir,
// todo en UNA transacción con foreign_key_check y persist(). Lo local gana siempre un
// conflicto. Los vectores entrantes se descartan: son derivados, se reconstruyen.
export async function importJsonBackupMerge(
  data: Record<string, any[]>,
  options: MergeImportOptions = {}
): Promise<MergeExecutionResult> {
  const lang = options.lang ?? 'es';
  const mode: MergeMode = options.mode ?? 'add-only';
  const copyConflicts = options.copyConflicts === true && mode === 'merge';

  const validation = validateJsonBackup(data, lang);
  if (!validation.valid) {
    throw new Error(validation.error || translateKey(lang, 'backup.err.invalidFile'));
  }

  const local = readLocalBackup();
  const plan = planMergeBackup(data, local, { mode, copyConflicts });
  const embeddingsDiscarded = validation.embeddings?.section !== undefined;

  const db = platformAdapter.getDatabase();
  const incomingById = new Map<string, Map<string, Record<string, any>>>();
  for (const table of MERGE_TABLE_ORDER) {
    const rows = data[table];
    const tableIndex = new Map<string, Record<string, any>>();
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (row && typeof row === 'object' && typeof (row as Record<string, any>).id === 'string') {
          tableIndex.set((row as Record<string, any>).id as string, row as Record<string, any>);
        }
      }
    }
    incomingById.set(table, tableIndex);
  }

  const insertRow = (table: string, row: Record<string, any>): void => {
    const normalized = normalizeRestoredRow(table, row);
    const keys = Object.keys(normalized);
    if (keys.length === 0) return;
    const cols = keys.join(', ');
    const placeholders = keys.map(() => '?').join(', ');
    const values = keys.map((key) => normalized[key]);
    db.run(`INSERT INTO ${table} (${cols}) VALUES (${placeholders});`, values);
  };

  db.run('PRAGMA foreign_keys = OFF;');
  db.run('BEGIN TRANSACTION;');
  try {
    for (const table of MERGE_TABLE_ORDER) {
      const entry = plan.tables.find((item) => item.table === table);
      if (!entry) continue;
      const tableIndex = incomingById.get(table) ?? new Map();
      for (const id of entry.toCreate) {
        const row = tableIndex.get(id);
        if (row) insertRow(table, row);
      }
      if (table === 'flashcard') {
        for (const id of entry.updated) {
          const incomingRow = tableIndex.get(id);
          if (!incomingRow) continue;
          const fields = advancedFlashcardFields(incomingRow);
          db.run(
            'UPDATE flashcard SET repetition_count = ?, interval_days = ?, ease_factor = ?, due_date = ?, last_reviewed = ? WHERE id = ?;',
            [
              fields.repetition_count,
              fields.interval_days,
              fields.ease_factor,
              fields.due_date,
              fields.last_reviewed,
              id
            ]
          );
        }
      }
      for (const copy of entry.copies) {
        insertRow(table, copy.row);
      }
    }
    db.run(SESSION_ENDED_AT_BACKFILL_SQL);
    const foreignKeyViolations = db.exec('PRAGMA foreign_key_check;');
    if (foreignKeyViolations.length && foreignKeyViolations[0].values.length > 0) {
      throw new Error(translateKey(lang, 'backup.err.unsafeRef'));
    }
    db.run('COMMIT;');
  } catch (err) {
    try {
      db.run('ROLLBACK;');
    } catch {
    }
    throw err;
  } finally {
    db.run('PRAGMA foreign_keys = ON;');
  }
  await platformAdapter.persist();

  return {
    created: plan.totalNew,
    updated: plan.totalUpdated,
    skipped: plan.totalIdentical,
    conflicts: plan.totalConflicts,
    orphans: plan.totalOrphans,
    copies: plan.totalCopies,
    embeddingsDiscarded
  };
}

export async function exportSqliteFile(): Promise<string> {
  const bytes = platformAdapter.exportDatabase();
  const filename = `crossedarts-backup-${new Date().toISOString().slice(0, 10)}.crossedarts.sqlite`;
  if (typeof document !== 'undefined') {
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/x-sqlite3' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
  return filename;
}

export async function importSqliteFile(file: File, lang: LanguageCode = 'es'): Promise<void> {
  if (file.size > 50 * 1024 * 1024) {
    throw new Error(translateKey(lang, 'backup.err.tooBig'));
  }
  const arrayBuffer = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  await platformAdapter.importDatabase(bytes);
}

export async function exportJsonBackup(options: { includeEmbeddings?: boolean; minify?: boolean } = {}): Promise<void> {
  const dump = await generateJsonBackupWithEmbeddings(options);
  downloadJsonFile(
    dump,
    `crossedarts-data-${new Date().toISOString().slice(0, 10)}.json`,
    { pretty: options.minify !== true }
  );
}

export function downloadJsonFile(
  payload: unknown,
  filename: string,
  options: { pretty?: boolean } = {}
): void {
  if (typeof document === 'undefined') return;
  let text = JSON.stringify(payload, null, options.pretty === false ? 0 : 2);
  if (text.length > LARGE_PAYLOAD_CHARS) {
    text = JSON.stringify(payload, null, 0);
  }
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function slugifyForFilename(title: string, fallback = 'recurso'): string {
  const slug = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || fallback;
}