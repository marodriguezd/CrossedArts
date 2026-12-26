
// Práctica = evidencia producida por el alumno: enlaces SET NULL, porque borrar una
// lección o recurso no debe destruir su trabajo. Función única: la migración de bases
// existentes construye la tabla con exactamente esta definición.
export function buildPracticeWorkTableSql(tableName: string): string {
  return `CREATE TABLE IF NOT EXISTS ${tableName} (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  resource_id TEXT REFERENCES learning_resource(id) ON DELETE SET NULL,
  lesson_id TEXT REFERENCES lesson(id) ON DELETE SET NULL,
  concept_id TEXT REFERENCES concept(id) ON DELETE SET NULL,
  kind TEXT DEFAULT 'exercise',
  status TEXT DEFAULT 'PLANNED',
  artifact_url TEXT,
  notes TEXT,
  self_rating INTEGER,
  completed_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  content TEXT,
  checklist TEXT
);`;
}

// Scope: dominio de tres valores (services/sessionScope.ts); global es ámbito explícito
// sin anclas, no ausencia. La tabla solo fuerza el dominio y que global no lleve ancla;
// NO exige ancla para resource/lesson: ON DELETE SET NULL desvincula sesiones ya
// terminadas y SQLite evalúa los CHECK en ese UPDATE interno, así que un CHECK de ancla
// hacía imposible borrar un recurso. La coherencia se valida al escribir y el scope
// efectivo se reclasifica al leer. Función única: rebuildLearningSessionTable() usa esta
// misma definición (dos copias a mano divergieron, y cualquier diferencia de formato
// relanzaba la migración en cada arranque). Regla F1 «cuenta como estudio»:
// status = completed AND ended_at IS NOT NULL (equivalente al finalized del backend;
// completed ya es el marcador de cierre, sin columna finalized duplicada). El predicado
// vive en dao/sessionQueries.ts.
export function buildLearningSessionTableSql(tableName: string): string {
  return `CREATE TABLE IF NOT EXISTS ${tableName} (
  id TEXT PRIMARY KEY,
  resource_id TEXT REFERENCES learning_resource(id) ON DELETE SET NULL,
  lesson_id TEXT REFERENCES lesson(id) ON DELETE SET NULL,
  scope TEXT NOT NULL DEFAULT 'global'
    CHECK (scope IN ('global', 'resource', 'lesson'))
    CHECK (scope <> 'global' OR (resource_id IS NULL AND lesson_id IS NULL)),
  started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  ended_at DATETIME,
  duration_minutes INTEGER DEFAULT 0,
  inactive_seconds INTEGER DEFAULT 0,
  mode TEXT DEFAULT 'flashcards',
  cards_reviewed INTEGER DEFAULT 0,
  questions_answered INTEGER DEFAULT 0,
  correct_answers INTEGER DEFAULT 0,
  status TEXT DEFAULT 'completed'
);`;
}

export const PRACTICE_WORK_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS idx_practice_work_resource ON practice_work(resource_id);
CREATE INDEX IF NOT EXISTS idx_practice_work_lesson ON practice_work(lesson_id);
CREATE INDEX IF NOT EXISTS idx_practice_work_status ON practice_work(status);`;

const PERFORMANCE_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_learning_resource_type_status ON learning_resource(type, status);
CREATE INDEX IF NOT EXISTS idx_learning_resource_created ON learning_resource(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_module_course_order ON module(course_id, order_index);
CREATE INDEX IF NOT EXISTS idx_lesson_module_order ON lesson(module_id, order_index);
CREATE INDEX IF NOT EXISTS idx_note_resource ON note(resource_id);
CREATE INDEX IF NOT EXISTS idx_note_lesson ON note(lesson_id);
CREATE INDEX IF NOT EXISTS idx_note_updated ON note(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_flashcard_resource ON flashcard(resource_id);
CREATE INDEX IF NOT EXISTS idx_flashcard_due ON flashcard(due_date);
CREATE INDEX IF NOT EXISTS idx_learning_session_status_started ON learning_session(status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_learning_session_resource ON learning_session(resource_id);
CREATE INDEX IF NOT EXISTS idx_learning_session_lesson ON learning_session(lesson_id);
CREATE INDEX IF NOT EXISTS idx_practice_work_concept ON practice_work(concept_id);`;

/** Fuente única de la lista de tablas de la base: `getDatabaseTables()`
 * (db/exportImport.ts, el respaldo) y `DEMO_DATA_TABLES` (db/demoManifest.ts)
 * derivan de aquí. El orden es el de captura/respaldo; el manifiesto demo va
 * el último porque es la única tabla que no es dato de usuario. */
export const DATABASE_TABLES: readonly string[] = [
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
  'media_asset',
  'demo_manifest'
];

// SCHEMA_SQL corre en CADA apertura y solo usa IF NOT EXISTS: crea tablas e índices sin
// tocar filas. Las columnas nuevas en tablas existentes NO van aquí: son las migraciones
// explícitas de sqliteBridge.ts.
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS learning_resource (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  cover_path TEXT,
  category TEXT DEFAULT 'General',
  status TEXT DEFAULT 'NOT_STARTED',
  source_path TEXT,
  type TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS course (
  id TEXT PRIMARY KEY REFERENCES learning_resource(id) ON DELETE CASCADE,
  instructor TEXT,
  difficulty TEXT DEFAULT 'BEGINNER',
  total_duration_minutes INTEGER DEFAULT 0,
  total_lessons INTEGER DEFAULT 0,
  completed_lessons INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS book (
  id TEXT PRIMARY KEY REFERENCES learning_resource(id) ON DELETE CASCADE,
  author TEXT,
  isbn TEXT,
  page_count INTEGER,
  current_page INTEGER DEFAULT 0,
  reading_percentage REAL DEFAULT 0.0
);

CREATE TABLE IF NOT EXISTS module (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  order_index INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS lesson (
  id TEXT PRIMARY KEY,
  module_id TEXT NOT NULL REFERENCES module(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT,
  order_index INTEGER DEFAULT 0,
  duration_minutes INTEGER DEFAULT 0,
  lesson_type TEXT DEFAULT 'VIDEO',
  media_url TEXT,
  is_completed BOOLEAN DEFAULT 0
);

-- Study sessions. The definition lives in buildLearningSessionTableSql() so
-- the existing-database migration cannot drift from it; the docblock there
-- explains why the anchor-requiring CHECK is absent on purpose.
${buildLearningSessionTableSql('learning_session')}

CREATE TABLE IF NOT EXISTS note (
  id TEXT PRIMARY KEY,
  resource_id TEXT REFERENCES learning_resource(id) ON DELETE SET NULL,
  lesson_id TEXT REFERENCES lesson(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  tags TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS flashcard (
  id TEXT PRIMARY KEY,
  resource_id TEXT REFERENCES learning_resource(id) ON DELETE CASCADE,
  lesson_id TEXT REFERENCES lesson(id) ON DELETE SET NULL,
  front TEXT NOT NULL,
  back TEXT NOT NULL,
  card_type TEXT DEFAULT 'standard',
  extra_data TEXT,
  repetition_count INTEGER DEFAULT 0,
  interval_days INTEGER DEFAULT 1,
  ease_factor REAL DEFAULT 2.5,
  due_date DATETIME DEFAULT CURRENT_TIMESTAMP,
  last_reviewed DATETIME
);

CREATE TABLE IF NOT EXISTS media_asset (
  id TEXT PRIMARY KEY,
  mime_type TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS concept (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  description TEXT
);

CREATE TABLE IF NOT EXISTS knowledge_connection (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  connection_type TEXT DEFAULT 'related_to',
  weight REAL DEFAULT 1.0
);

-- knowledge_connection is polymorphic (either end may be a concept, resource,
-- course, module, lesson, or note), so foreign keys are deliberately NOT
-- enforced. Existence integrity is validated in the application; the triple
-- unique index prevents exact duplicates and the endpoint indexes speed up
-- pruning of orphaned connections.
CREATE INDEX IF NOT EXISTS idx_knowledge_connection_source ON knowledge_connection(source_id);
CREATE INDEX IF NOT EXISTS idx_knowledge_connection_target ON knowledge_connection(target_id);

-- Practice work: learner-produced artifacts linked to learning (resource,
-- lesson, or concept). Added ADDITIVELY: the DDL uses IF NOT EXISTS and runs on
-- every open, so existing databases migrate themselves without data loss. Links
-- use SET NULL (see buildPracticeWorkTableSql): deleting the parent must not
-- destroy the user's work. Legacy databases with CASCADE are rebuilt by
-- migratePracticeWorkParentCascade().
${buildPracticeWorkTableSql('practice_work')}
${PRACTICE_WORK_INDEX_SQL}

-- Learning goals: personal planning derived from real data. Progress is NEVER
-- persisted here: it is computed on every read from the linked resource,
-- practice work, or study sessions. Added ADDITIVELY (IF NOT EXISTS on every
-- open): existing databases create the table on their own without touching
-- their data.
CREATE TABLE IF NOT EXISTS learning_goal (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  kind TEXT NOT NULL DEFAULT 'course',
  resource_id TEXT REFERENCES learning_resource(id) ON DELETE SET NULL,
  target_value REAL,
  target_date DATETIME,
  status TEXT NOT NULL DEFAULT 'active',
  completed_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_learning_goal_status ON learning_goal(status);
CREATE INDEX IF NOT EXISTS idx_learning_goal_resource ON learning_goal(resource_id);

-- Demo manifest: qué filas vinieron de un preset demo. La marca NO vive en las
-- filas de dominio (no hay is_demo que mantener en cada DAO): vive aquí, escrita
-- al cargar el preset capturando los ids de TODAS las filas de la base recién
-- construida (db/demoManifest.ts). Lo que el usuario crea después nunca entra.
-- «Quitar datos demo» borra exactamente estas filas y limpia el manifiesto.
-- La columna id (table_name || ':' || row_id) cumple el contrato de respaldo del
-- repo: validateJsonBackup exige una PK «id» de texto en TODAS las tablas de
-- getDatabaseTables(). Sin FKs a propósito: el manifiesto debe sobrevivir a que
-- el usuario borre a mano parte de la demo (la entrada queda huérfana y el
-- borrado selectivo la ignora sin fallar).
CREATE TABLE IF NOT EXISTS demo_manifest (
  id TEXT PRIMARY KEY,
  table_name TEXT NOT NULL,
  row_id TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_demo_manifest_table_row ON demo_manifest(table_name, row_id);
CREATE INDEX IF NOT EXISTS idx_demo_manifest_row ON demo_manifest(row_id);
${PERFORMANCE_INDEXES_SQL}
-- The 'content' and 'checklist' columns of practice_work exist only in new
-- databases; the idempotent migratePracticeWorkspace() migration adds them to
-- databases created by earlier versions (ALTER TABLE ADD COLUMN).
`;

// En migración explícita, no en el DDL base: las bases existentes deben deduplicarse antes.
export const KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL =
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_knowledge_connection_triple ON knowledge_connection(source_id, target_id, connection_type);';

