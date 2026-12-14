import type { Database } from 'sql.js';

import {
  KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL,
  PRACTICE_WORK_INDEX_SQL,
  SCHEMA_SQL,
  buildLearningSessionTableSql,
  buildPracticeWorkTableSql
} from './schema.ts';
import { backfillDemoManifest } from './demoManifest.ts';
import { SESSION_ENDED_AT_BACKFILL_SQL } from './dao/sessionQueries.ts';

// Ciclo de vida del esquema al abrir una base existente: migraciones
// incrementales + completar el esquema + validación estricta. Nació
// como métodos privados del bridge web (sqliteBridge.ts) y se extrajo
// aquí, sin cambios de comportamiento, para que TODAS las superficies
// que abren una base (bridge web, espejo Tauri, espejo hub) apliquen
// exactamente el mismo tratamiento: antes los espejos abrían la base
// sin migrarla ni validarla, y una base de una versión anterior
// arrastraba el esquema viejo en silencio.

export function applyMigrationsAndCompleteSchema(db: Database, presetRowIdIndex?: Map<string, Set<string>>): boolean {
  try {
    const migratedResource = migrateLearningResourceSourcePath(db);
    const migratedSession = migrateLearningSession(db);
    const migratedLesson = migrateLessonContent(db);
    const migratedFlashcard = migrateFlashcardLessonId(db);
    const migratedOcclusion = migrateFlashcardOcclusion(db);
    const migratedNote = migrateNoteLessonId(db);
    const migratedGraph = migrateKnowledgeConnectionIndex(db);
    const migratedPractice = migratePracticeWorkspace(db);
    const migratedPracticeCascade = migratePracticeWorkParentCascade(db);

    db.run(SCHEMA_SQL);

    // Retro-marca demo: SCHEMA_SQL acaba de crear demo_manifest (vacía) en
    // las bases anteriores a esta función; si la base ya traía la demo
    // cargada sin manifiesto, se marcan sus filas por id de preset. Con el
    // manifiesto ya poblado no se toca nada.
    const backfilledDemoManifest = presetRowIdIndex ? backfillDemoManifest(db, presetRowIdIndex) : false;

    // Backfill F2: tras el rebuild y SCHEMA_SQL, aunque migrateLearningSession no reconstruya
    // (una base vieja puede guardar completed sin ended_at). Su retorno se suma a migrated.
    const backfilledSessionEndedAt = backfillCompletedSessionEndedAt(db);

    db.run('CREATE INDEX IF NOT EXISTS idx_flashcard_lesson ON flashcard(lesson_id);');
    db.run(KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL);

    return (
      migratedResource ||
      migratedSession ||
      migratedLesson ||
      migratedFlashcard ||
      migratedOcclusion ||
      migratedNote ||
      migratedGraph ||
      migratedPractice ||
      migratedPracticeCascade ||
      backfilledSessionEndedAt ||
      backfilledDemoManifest
    );
  } finally {
    db.run('PRAGMA foreign_keys = ON;');
  }
}

export function validateDatabaseSchema(db: Database): void {
  const requiredColumns: Record<string, string[]> = {
    learning_resource: [
      'id',
      'title',
      'description',
      'cover_path',
      'category',
      'status',
      'source_path',
      'type',
      'created_at',
      'updated_at'
    ],
    course: ['id', 'instructor', 'difficulty', 'total_duration_minutes', 'total_lessons', 'completed_lessons'],
    book: ['id', 'author', 'isbn', 'page_count', 'current_page', 'reading_percentage'],
    module: ['id', 'course_id', 'title', 'order_index'],
    lesson: [
      'id',
      'module_id',
      'title',
      'content',
      'order_index',
      'duration_minutes',
      'lesson_type',
      'media_url',
      'is_completed'
    ],
    learning_session: [
      'id',
      'resource_id',
      'lesson_id',
      'scope',
      'started_at',
      'ended_at',
      'duration_minutes',
      'inactive_seconds',
      'mode',
      'cards_reviewed',
      'questions_answered',
      'correct_answers',
      'status'
    ],
    note: ['id', 'resource_id', 'lesson_id', 'title', 'content', 'tags', 'created_at', 'updated_at'],
    flashcard: [
      'id',
      'resource_id',
      'lesson_id',
      'front',
      'back',
      'card_type',
      'extra_data',
      'repetition_count',
      'interval_days',
      'ease_factor',
      'due_date',
      'last_reviewed'
    ],
    concept: ['id', 'name', 'description'],
    knowledge_connection: ['id', 'source_id', 'target_id', 'connection_type', 'weight'],
    practice_work: [
      'id',
      'title',
      'description',
      'resource_id',
      'lesson_id',
      'concept_id',
      'kind',
      'status',
      'artifact_url',
      'notes',
      'self_rating',
      'completed_at',
      'created_at',
      'updated_at',
      'content',
      'checklist'
    ],
    learning_goal: [
      'id',
      'title',
      'description',
      'kind',
      'resource_id',
      'target_value',
      'target_date',
      'status',
      'completed_at',
      'created_at',
      'updated_at'
    ],
    media_asset: ['id', 'mime_type', 'data', 'created_at'],
    demo_manifest: ['id', 'table_name', 'row_id']
  };
  for (const [table, columns] of Object.entries(requiredColumns)) {
    const info = db.exec(`PRAGMA table_info(${table})`);
    if (!info.length || !info[0].values.length) throw new Error(`Falta la tabla requerida: ${table}`);
    const present = new Set(info[0].values.map((row) => String(row[1])));
    const missing = columns.filter((column) => !present.has(column));
    if (missing.length) throw new Error(`La tabla ${table} no contiene las columnas requeridas: ${missing.join(', ')}`);
  }
}

// validateDatabaseSchema exige la columna: sin esta migración una base anterior nunca
// podría abrir (el validador era más estricto que el migrador).
function migrateLearningResourceSourcePath(db: Database): boolean {
  const info = db.exec('PRAGMA table_info(learning_resource)');
  if (!info.length || !info[0].values.length) return false;
  if (info[0].values.some((row) => String(row[1]) === 'source_path')) return false;
  db.run('ALTER TABLE learning_resource ADD COLUMN source_path TEXT;');
  return true;
}

function migrateLessonContent(db: Database): boolean {
  const info = db.exec('PRAGMA table_info(lesson)');
  if (!info.length || !info[0].values.length) return false;
  const hasContent = info[0].values.some((row) => String(row[1]) === 'content');
  if (hasContent) return false;
  db.run('ALTER TABLE lesson ADD COLUMN content TEXT;');
  return true;
}

function migrateFlashcardLessonId(db: Database): boolean {
  const info = db.exec('PRAGMA table_info(flashcard)');
  if (!info.length || !info[0].values.length) return false;
  const hasLessonId = info[0].values.some((row) => String(row[1]) === 'lesson_id');
  let migrated = false;
  if (!hasLessonId) {
    db.run('ALTER TABLE flashcard ADD COLUMN lesson_id TEXT REFERENCES lesson(id) ON DELETE SET NULL;');
    migrated = true;
  }
  db.run('CREATE INDEX IF NOT EXISTS idx_flashcard_lesson ON flashcard(lesson_id);');
  return migrated;
}

function migrateFlashcardOcclusion(db: Database): boolean {
  const info = db.exec('PRAGMA table_info(flashcard)');
  if (!info.length || !info[0].values.length) return false;
  const columns = new Set(info[0].values.map((row) => String(row[1])));
  let migrated = false;
  if (!columns.has('card_type')) {
    db.run("ALTER TABLE flashcard ADD COLUMN card_type TEXT DEFAULT 'standard';");
    migrated = true;
  }
  if (!columns.has('extra_data')) {
    db.run('ALTER TABLE flashcard ADD COLUMN extra_data TEXT;');
    migrated = true;
  }
  return migrated;
}

function migrateNoteLessonId(db: Database): boolean {
  const info = db.exec('PRAGMA table_info(note)');
  if (!info.length || !info[0].values.length) return false;
  const hasLessonId = info[0].values.some((row) => String(row[1]) === 'lesson_id');
  if (hasLessonId) return false;
  db.run('ALTER TABLE note ADD COLUMN lesson_id TEXT REFERENCES lesson(id) ON DELETE SET NULL;');
  return true;
}

function migrateKnowledgeConnectionIndex(db: Database): boolean {
  const info = db.exec('PRAGMA table_info(knowledge_connection)');
  if (!info.length || !info[0].values.length) return false;

  const columns = new Set(info[0].values.map((row) => String(row[1])));
  let migrated = false;
  if (!columns.has('connection_type')) {
    db.run("ALTER TABLE knowledge_connection ADD COLUMN connection_type TEXT DEFAULT 'related_to';");
    migrated = true;
  }
  if (!columns.has('weight')) {
    db.run('ALTER TABLE knowledge_connection ADD COLUMN weight REAL DEFAULT 1.0;');
    migrated = true;
  }

  const existing = db.exec(
    "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_knowledge_connection_triple'"
  );
  if (existing.length && existing[0].values.length) return migrated;

  // Deduplicar tripletas exactas ANTES del índice único, conservando el id menor.
  // Sin FK en los extremos: son polimórficos.
  const dupes = db.exec(`
    SELECT source_id, target_id, connection_type, COUNT(*) AS c
    FROM knowledge_connection
    GROUP BY source_id, target_id, connection_type
    HAVING c > 1
  `);
  if (dupes.length) {
    for (const row of dupes[0].values) {
      const [sourceId, targetId, connectionType] = row;
      const rows = db.exec(
        'SELECT id FROM knowledge_connection WHERE source_id = ? AND target_id = ? AND connection_type = ? ORDER BY id ASC',
        [sourceId, targetId, connectionType]
      );
      if (rows.length) {
        for (let i = 1; i < rows[0].values.length; i++) {
          db.run('DELETE FROM knowledge_connection WHERE id = ?', [rows[0].values[i][0]]);
        }
      }
    }
  }

  db.run('CREATE INDEX IF NOT EXISTS idx_knowledge_connection_source ON knowledge_connection(source_id);');
  db.run('CREATE INDEX IF NOT EXISTS idx_knowledge_connection_target ON knowledge_connection(target_id);');
  db.run(KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL);
  return true;
}

// F2: las completed viejas sin ended_at quedarían fuera del predicado canónico de estudio;
// se reconstruye como started_at + duration_minutes, nunca como «ahora». Si started_at
// falta o no parsea, queda NULL y excluida.
function backfillCompletedSessionEndedAt(db: Database): boolean {
  const info = db.exec('PRAGMA table_info(learning_session)');
  if (!info.length || !info[0].values.length) return false;
  const columns = new Set(info[0].values.map((row) => String(row[1])));
  if (!columns.has('ended_at') || !columns.has('started_at') || !columns.has('status')) return false;
  db.run(SESSION_ENDED_AT_BACKFILL_SQL);
  return db.getRowsModified() > 0;
}

// Reconstruye si el esquema vivo no es el actual: SQLite no añade ni quita CHECK con ALTER.
// El scope declarado se conserva (un resource desvinculado por ON DELETE SET NULL es
// legítimo y se reclasifica al leer): nunca se reescribe la historia.
export function migrateLearningSession(db: Database): boolean {
  const info = db.exec('PRAGMA table_info(learning_session)');
  if (!info.length || !info[0].values.length) return false;

  const columns = info[0].values.map((row) => ({
    name: String(row[1]),
    notNull: Number(row[3]) === 1
  }));

  const hasMode = columns.some((c) => c.name === 'mode');
  const hasLessonId = columns.some((c) => c.name === 'lesson_id');
  const hasScope = columns.some((c) => c.name === 'scope');
  const resourceNotNull = columns.find((c) => c.name === 'resource_id')?.notNull === true;

  if (hasMode && !resourceNotNull && hasLessonId && hasScope && hasSessionScopeChecks(db)) {
    return false;
  }

  db.run('PRAGMA foreign_keys = OFF;');
  try {
    rebuildLearningSessionTable(db, columns);
  } finally {
    db.run('PRAGMA foreign_keys = ON;');
  }
  return true;
}

// El DDL se compara normalizando espacios: comparar el texto crudo hacía que cualquier
// reformateo marcara la tabla obsoleta y se reconstruyera (y persistiera) en CADA arranque.
// Exige los predicados vigentes y la AUSENCIA del CHECK retirado de ancla resource: ese
// CHECK se evaluaba en el UPDATE interno del ON DELETE SET NULL y hacía imposible
// borrar un recurso en vez de desvincular su historia.
function hasSessionScopeChecks(db: Database): boolean {
  const rows = db.exec("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'learning_session'");
  const raw = rows.length && rows[0].values.length ? String(rows[0].values[0][0] ?? '') : '';
  const ddl = raw.replace(/\s+/g, ' ');
  return (
    ddl.includes("scope IN ('global', 'resource', 'lesson')") &&
    ddl.includes("scope <> 'global' OR (resource_id IS NULL AND lesson_id IS NULL)") &&
    !ddl.includes("scope <> 'resource' OR resource_id IS NOT NULL")
  );
}

// Dentro de una transacción: un fallo no debe dejar la tabla a medio migrar. La tabla
// temporal sale del builder canónico, así que migrada y fresca nunca divergen.
function rebuildLearningSessionTable(db: Database, columns: Array<{ name: string; notNull: boolean }>): void {
  const legacyColumns = new Set(columns.map((c) => c.name));
  const legacyExpr = (name: string, fallbackSql: string): string =>
    legacyColumns.has(name) ? `COALESCE(${name}, ${fallbackSql})` : fallbackSql;
  const modeExpr = legacyExpr('mode', "'flashcards'");
  const cardsExpr = legacyExpr('cards_reviewed', '0');
  const questionsExpr = legacyExpr('questions_answered', '0');
  const correctExpr = legacyExpr('correct_answers', '0');
  const statusExpr = legacyExpr('status', "'completed'");
  const lessonExpr = legacyColumns.has('lesson_id') ? 'lesson_id' : 'NULL';
  const startedExpr = legacyExpr('started_at', 'CURRENT_TIMESTAMP');
  const endedExpr = legacyExpr('ended_at', 'NULL');
  const durationExpr = legacyExpr('duration_minutes', '0');
  const inactiveExpr = legacyExpr('inactive_seconds', '0');

  const derivedScope = `CASE WHEN ${lessonExpr} IS NOT NULL THEN 'lesson' WHEN resource_id IS NOT NULL THEN 'resource' ELSE 'global' END`;
  const scopeExpr = legacyColumns.has('scope')
    ? `CASE
         WHEN scope IN ('lesson', 'resource', 'global')
          AND NOT (scope = 'global' AND (${lessonExpr} IS NOT NULL OR resource_id IS NOT NULL))
         THEN scope
         ELSE ${derivedScope}
       END`
    : derivedScope;

  db.run('BEGIN TRANSACTION;');
  try {
    db.run(buildLearningSessionTableSql('learning_session_migrated'));
    db.run(`
    INSERT INTO learning_session_migrated
      (id, resource_id, lesson_id, scope, started_at, ended_at, duration_minutes, inactive_seconds, mode, cards_reviewed, questions_answered, correct_answers, status)
    SELECT id, resource_id, ${lessonExpr}, ${scopeExpr}, ${startedExpr}, ${endedExpr}, ${durationExpr}, ${inactiveExpr},
           ${modeExpr}, ${cardsExpr}, ${questionsExpr}, ${correctExpr}, ${statusExpr}
    FROM learning_session;
  `);
    db.run('DROP TABLE learning_session;');
    db.run('ALTER TABLE learning_session_migrated RENAME TO learning_session;');
    db.run('COMMIT;');
  } catch (err) {
    try {
      db.run('ROLLBACK;');
    } catch {
      /* ya revertida */
    }
    throw err;
  }
}

function migratePracticeWorkspace(db: Database): boolean {
  const info = db.exec('PRAGMA table_info(practice_work)');
  if (!info.length || !info[0].values.length) return false;
  const present = new Set(info[0].values.map((row) => String(row[1])));
  let migrated = false;
  if (!present.has('content')) {
    db.run('ALTER TABLE practice_work ADD COLUMN content TEXT;');
    migrated = true;
  }
  if (!present.has('checklist')) {
    db.run('ALTER TABLE practice_work ADD COLUMN checklist TEXT;');
    migrated = true;
  }
  return migrated;
}

// Las bases viejas declaraban resource_id/lesson_id con ON DELETE CASCADE: borrar un padre
// destruía trabajo del usuario. SQLite no altera una FK in situ: se reconstruye la tabla
// conservando TODAS las filas.
function migratePracticeWorkParentCascade(db: Database): boolean {
  const fkInfo = db.exec('PRAGMA foreign_key_list(practice_work)');
  if (!fkInfo.length || !fkInfo[0].values.length) return false;

  const hasCascadeParent = fkInfo[0].values.some((row) => {
    const referencedTable = String(row[2]);
    const onDelete = String(row[6]).toUpperCase();
    return (referencedTable === 'learning_resource' || referencedTable === 'lesson') && onDelete === 'CASCADE';
  });
  if (!hasCascadeParent) return false;

  const info = db.exec('PRAGMA table_info(practice_work)');
  const existingColumns = new Set(info[0].values.map((row) => String(row[1])));
  const targetColumns = [
    'id',
    'title',
    'description',
    'resource_id',
    'lesson_id',
    'concept_id',
    'kind',
    'status',
    'artifact_url',
    'notes',
    'self_rating',
    'completed_at',
    'created_at',
    'updated_at',
    'content',
    'checklist'
  ];
  const sharedColumns = targetColumns.filter((column) => existingColumns.has(column));

  // PRAGMA foreign_keys no cambia dentro de una transacción.
  db.run('PRAGMA foreign_keys = OFF;');
  try {
    db.run('BEGIN TRANSACTION;');
    db.run(buildPracticeWorkTableSql('practice_work_migrated'));
    if (sharedColumns.length) {
      const list = sharedColumns.join(', ');
      db.run(`INSERT INTO practice_work_migrated (${list}) SELECT ${list} FROM practice_work;`);
    }
    db.run('DROP TABLE practice_work;');
    db.run('ALTER TABLE practice_work_migrated RENAME TO practice_work;');
    db.run(PRACTICE_WORK_INDEX_SQL);
    db.run('COMMIT;');
  } catch (err) {
    try {
      db.run('ROLLBACK;');
    } catch {
      /* already rolled back */
    }
    throw err;
  } finally {
    db.run('PRAGMA foreign_keys = ON;');
  }
  return true;
}
