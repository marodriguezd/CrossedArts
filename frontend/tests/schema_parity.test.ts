import test from 'node:test';
import assert from 'node:assert';
import initSqlJs from 'sql.js';
import { dbBridge } from '../src/db/sqliteBridge.ts';
import { SCHEMA_SQL } from '../src/db/schema.ts';

/**
 * Frontend equivalent of the backend
 * `test_fresh_create_all_and_migrated_schema_agree` (backend/tests/test_migrations.py).
 *
 * A fresh install runs `SCHEMA_SQL` (`buildFreshDatabase`); an existing
 * install runs the same `SCHEMA_SQL` PLUS the idempotent migrations in
 * `sqliteBridge.applyMigrationsAndCompleteSchema` (ADD COLUMNs, table
 * rebuilds, dedup, backfills). Both paths must land on the SAME schema:
 * AGENTS.md section 3 makes this a contract, because a migration once left
 * `note.created_at`/`updated_at` nullable only on migrated installs.
 *
 * The comparison is table by table over the same four keys as the backend
 * test: columns (name + nullability), foreign keys (with ON DELETE), CHECKs
 * and indexes. Column ORDER is deliberately not compared: SQLite appends an
 * `ADD COLUMN` migration at the end of the table, so a migrated table lists
 * e.g. `note.lesson_id` last while a fresh one lists it third. The contract
 * is the SET of columns, exactly as the backend test compares sets.
 *
 * How each side is built, using only public bridge API (no new exports):
 * - Fresh: `dbBridge.resetClean()` builds the canonical database.
 * - Migrated: a legacy database is built with a standalone sql.js instance
 *   (the shape an old install had), exported to bytes and fed through
 *   `dbBridge.importDatabase()`, which runs the exact migration path the
 *   bridge runs on boot (`applyMigrationsAndCompleteSchema`).
 */

interface TableSchema {
  columns: string[];
  foreignKeys: string[];
  checks: string[];
  indexes: string[];
}

type SchemaSnapshot = Record<string, TableSchema>;

/** Collapse whitespace and strip redundant outer parentheses (backend `_normalize_check`). */
function normalizeCheck(sqltext: string): string {
  let value = sqltext.split(/\s+/).join(' ').trim();
  while (value.startsWith('(') && value.endsWith(')')) {
    let depth = 0;
    let redundant = true;
    for (let index = 0; index < value.length; index++) {
      if (value[index] === '(') depth++;
      else if (value[index] === ')') {
        depth--;
        if (depth === 0 && index !== value.length - 1) {
          redundant = false;
          break;
        }
      }
    }
    if (!redundant || depth !== 0) break;
    value = value.slice(1, -1).trim();
  }
  return value;
}

/** Extract every `CHECK (...)` predicate from a stored CREATE TABLE statement. */
function extractChecks(createTableSql: string): string[] {
  const checks: string[] = [];
  const pattern = /CHECK\s*\(/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(createTableSql)) !== null) {
    const openIndex = createTableSql.indexOf('(', match.index);
    let depth = 0;
    let i = openIndex;
    for (; i < createTableSql.length; i++) {
      const ch = createTableSql[i];
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) break;
      }
    }
    checks.push(normalizeCheck(createTableSql.slice(openIndex + 1, i)));
  }
  return checks.sort();
}

function snapshotSchema(db: any): SchemaSnapshot {
  const snapshot: SchemaSnapshot = {};
  const tablesRes = db.exec(
    "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  );
  if (!tablesRes.length) return snapshot;
  for (const [table, createSql] of tablesRes[0].values as Array<[string, string]>) {
    // Columns: (name, nullability), as a set — same key as the backend test.
    const columns: string[] = [];
    const infoRes = db.exec(`PRAGMA table_info(${table})`);
    if (infoRes.length) {
      for (const row of infoRes[0].values as any[][]) {
        columns.push(`${String(row[1])}|${Number(row[3]) === 1 ? 'NOT NULL' : 'NULL'}`);
      }
    }

    // Foreign keys: constrained columns (in order), referred table/columns,
    // ON DELETE action, uppercased. Composite keys are grouped by their id.
    const foreignKeys: string[] = [];
    const fkRes = db.exec(`PRAGMA foreign_key_list(${table})`);
    if (fkRes.length) {
      const byId = new Map<number, { from: string[]; to: string[]; refTable: string; onDelete: string }>();
      for (const row of fkRes[0].values as any[][]) {
        const [id, , refTable, from, to, , onDelete] = row;
        let entry = byId.get(Number(id));
        if (!entry) {
          entry = { from: [], to: [], refTable: String(refTable), onDelete: String(onDelete ?? '').toUpperCase() };
          byId.set(Number(id), entry);
        }
        entry.from.push(String(from));
        entry.to.push(String(to));
      }
      for (const entry of byId.values()) {
        foreignKeys.push(`${entry.from.join(',')} -> ${entry.refTable}(${entry.to.join(',')}) ON DELETE ${entry.onDelete}`);
      }
    }

    // Indexes: name, uniqueness flag and column list. sqlite_autoindex entries
    // are kept: they are the visible form of UNIQUE constraints.
    const indexes: string[] = [];
    const idxRes = db.exec(`PRAGMA index_list(${table})`);
    if (idxRes.length) {
      for (const row of idxRes[0].values as any[][]) {
        const [, name, unique] = row;
        const info = db.exec(`PRAGMA index_info(${String(name)})`);
        const cols = info.length
          ? (info[0].values as any[][]).map((r) => String(r[2]))
          : [];
        indexes.push(`${String(name)}|unique=${Number(unique)}|${cols.join(',')}`);
      }
    }

    snapshot[table] = {
      columns: columns.sort(),
      foreignKeys: foreignKeys.sort(),
      checks: extractChecks(createSql),
      indexes: indexes.sort()
    };
  }
  return snapshot;
}

/** Backend-style diff: per table and key, what each side is missing. */
function assertSchemasAgree(fresh: SchemaSnapshot, migrated: SchemaSnapshot): void {
  assert.deepStrictEqual(
    Object.keys(migrated).sort(),
    Object.keys(fresh).sort(),
    `Table sets differ. Only in fresh: ${Object.keys(fresh).filter((t) => !(t in migrated)).join(', ') || 'none'}; ` +
      `only in migrated: ${Object.keys(migrated).filter((t) => !(t in fresh)).join(', ') || 'none'}`
  );
  const divergent: Record<string, Record<string, { missingInFresh: string[]; missingInMigrated: string[] }>> = {};
  for (const table of Object.keys(fresh)) {
    for (const key of ['columns', 'foreignKeys', 'checks', 'indexes'] as const) {
      const freshSet = new Set(fresh[table][key]);
      const migratedSet = new Set(migrated[table][key]);
      if (freshSet.size !== migratedSet.size || [...freshSet].some((v) => !migratedSet.has(v))) {
        divergent[table] ??= {};
        divergent[table][key] = {
          missingInFresh: [...migratedSet].filter((v) => !freshSet.has(v)).sort(),
          missingInMigrated: [...freshSet].filter((v) => !migratedSet.has(v)).sort()
        };
      }
    }
  }
  assert.deepStrictEqual(divergent, {}, `Schema diverges between a fresh and a migrated install: ${JSON.stringify(divergent, null, 2)}`);
}

/**
 * Legacy database: the shape an install from before the migrations had.
 * Every migration in `sqliteBridge.applyMigrationsAndCompleteSchema` must
 * fire on it at least once:
 * - `learning_resource` without `source_path`
 * - `lesson` without `content`
 * - `flashcard` without `lesson_id`, `card_type`, `extra_data`
 * - `note` without `lesson_id`
 * - `knowledge_connection` without `connection_type`/`weight`, without any
 *   index, and with an exact-duplicate triplet (dedup keeps the lowest id)
 * - `practice_work` with `ON DELETE CASCADE` parents and without
 *   `content`/`checklist` (table rebuild)
 * - `learning_session` in its pre-scope shape: `resource_id NOT NULL`, no
 *   `mode`, `lesson_id` or `scope` (table rebuild + `ended_at` backfill)
 * - `learning_goal` and `media_asset` absent (created by `SCHEMA_SQL`)
 * A few user rows are included so the migrations run over real data.
 */
async function buildLegacyDatabaseBytes(): Promise<Uint8Array> {
  const SQL = await initSqlJs();
  const legacy = new SQL.Database();
  legacy.run(`
    CREATE TABLE learning_resource (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      cover_path TEXT,
      category TEXT DEFAULT 'General',
      status TEXT DEFAULT 'NOT_STARTED',
      type TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE course (
      id TEXT PRIMARY KEY REFERENCES learning_resource(id) ON DELETE CASCADE,
      instructor TEXT,
      difficulty TEXT DEFAULT 'BEGINNER',
      total_duration_minutes INTEGER DEFAULT 0,
      total_lessons INTEGER DEFAULT 0,
      completed_lessons INTEGER DEFAULT 0
    );
    CREATE TABLE book (
      id TEXT PRIMARY KEY REFERENCES learning_resource(id) ON DELETE CASCADE,
      author TEXT,
      isbn TEXT,
      page_count INTEGER,
      current_page INTEGER DEFAULT 0,
      reading_percentage REAL DEFAULT 0.0
    );
    CREATE TABLE module (
      id TEXT PRIMARY KEY,
      course_id TEXT NOT NULL REFERENCES course(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      order_index INTEGER DEFAULT 0
    );
    CREATE TABLE lesson (
      id TEXT PRIMARY KEY,
      module_id TEXT NOT NULL REFERENCES module(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      order_index INTEGER DEFAULT 0,
      duration_minutes INTEGER DEFAULT 0,
      lesson_type TEXT DEFAULT 'VIDEO',
      media_url TEXT,
      is_completed BOOLEAN DEFAULT 0
    );
    CREATE TABLE learning_session (
      id TEXT PRIMARY KEY,
      resource_id TEXT NOT NULL REFERENCES learning_resource(id),
      started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      ended_at DATETIME,
      duration_minutes INTEGER DEFAULT 0,
      inactive_seconds INTEGER DEFAULT 0
    );
    CREATE TABLE note (
      id TEXT PRIMARY KEY,
      resource_id TEXT REFERENCES learning_resource(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      tags TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE flashcard (
      id TEXT PRIMARY KEY,
      resource_id TEXT REFERENCES learning_resource(id) ON DELETE CASCADE,
      front TEXT NOT NULL,
      back TEXT NOT NULL,
      repetition_count INTEGER DEFAULT 0,
      interval_days INTEGER DEFAULT 1,
      ease_factor REAL DEFAULT 2.5,
      due_date DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_reviewed DATETIME
    );
    CREATE TABLE concept (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      description TEXT
    );
    CREATE TABLE knowledge_connection (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      target_id TEXT NOT NULL
    );
    CREATE TABLE practice_work (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      resource_id TEXT REFERENCES learning_resource(id) ON DELETE CASCADE,
      lesson_id TEXT REFERENCES lesson(id) ON DELETE CASCADE,
      concept_id TEXT REFERENCES concept(id) ON DELETE SET NULL,
      kind TEXT DEFAULT 'exercise',
      status TEXT DEFAULT 'PLANNED',
      artifact_url TEXT,
      notes TEXT,
      self_rating INTEGER,
      completed_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    INSERT INTO learning_resource (id, title, type) VALUES ('legacy-res', 'Legacy Course', 'course');
    INSERT INTO course (id, instructor) VALUES ('legacy-res', 'Teacher X');
    INSERT INTO module (id, course_id, title) VALUES ('legacy-mod', 'legacy-res', 'Legacy Module');
    INSERT INTO lesson (id, module_id, title) VALUES ('legacy-lesson', 'legacy-mod', 'Legacy Lesson');
    INSERT INTO learning_session (id, resource_id, duration_minutes) VALUES ('legacy-ses', 'legacy-res', 45);
    INSERT INTO note (id, resource_id, title, content) VALUES ('legacy-note', 'legacy-res', 'Valuable Note', 'Do not lose this');
    INSERT INTO flashcard (id, resource_id, front, back) VALUES ('legacy-fc', 'legacy-res', 'Front', 'Back');
    INSERT INTO concept (id, name) VALUES ('legacy-c1', 'Concept One');
    INSERT INTO concept (id, name) VALUES ('legacy-c2', 'Concept Two');
    INSERT INTO knowledge_connection (id, source_id, target_id) VALUES ('kc-legacy-zzz', 'legacy-c1', 'legacy-c2');
    INSERT INTO knowledge_connection (id, source_id, target_id) VALUES ('kc-legacy-aaa', 'legacy-c1', 'legacy-c2');
    INSERT INTO practice_work (id, title, resource_id, lesson_id) VALUES ('legacy-pw', 'Legacy Work', 'legacy-res', 'legacy-lesson');
  `);
  const bytes = legacy.export();
  legacy.close();
  return bytes;
}

/**
 * Legacy database carrying the RETIRED session scope CHECK
 * (`scope <> 'resource' OR resource_id IS NOT NULL`): that CHECK made
 * `ON DELETE SET NULL` fail, so deleting a resource became impossible
 * instead of unlinking the session. A database still carrying it must be
 * rebuilt exactly once, and the rebuild must preserve the declared scope of
 * every row. Everything else is already current, so only the session table
 * exercises a migration here.
 */
async function buildRetiredCheckDatabaseBytes(): Promise<Uint8Array> {
  const SQL = await initSqlJs();
  const legacy = new SQL.Database();
  legacy.run(SCHEMA_SQL);
  legacy.run('DROP TABLE learning_session;');
  legacy.run(`
    CREATE TABLE learning_session (
      id TEXT PRIMARY KEY,
      resource_id TEXT REFERENCES learning_resource(id) ON DELETE SET NULL,
      lesson_id TEXT REFERENCES lesson(id) ON DELETE SET NULL,
      scope TEXT NOT NULL DEFAULT 'global'
        CHECK (scope IN ('global', 'resource', 'lesson'))
        CHECK (scope <> 'global' OR (resource_id IS NULL AND lesson_id IS NULL))
        CHECK (scope <> 'resource' OR resource_id IS NOT NULL),
      started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      ended_at DATETIME,
      duration_minutes INTEGER DEFAULT 0,
      inactive_seconds INTEGER DEFAULT 0,
      mode TEXT DEFAULT 'flashcards',
      cards_reviewed INTEGER DEFAULT 0,
      questions_answered INTEGER DEFAULT 0,
      correct_answers INTEGER DEFAULT 0,
      status TEXT DEFAULT 'completed'
    );
    INSERT INTO learning_resource (id, title, type) VALUES ('rc-res', 'Retired Check Course', 'course');
    INSERT INTO course (id, instructor) VALUES ('rc-res', 'Teacher Y');
    INSERT INTO module (id, course_id, title) VALUES ('rc-mod', 'rc-res', 'Module');
    INSERT INTO lesson (id, module_id, title) VALUES ('rc-lesson', 'rc-mod', 'Lesson');
    INSERT INTO learning_session (id, resource_id, lesson_id, scope, mode, duration_minutes)
      VALUES ('rc-ses-resource', 'rc-res', NULL, 'resource', 'flashcards', 12);
    INSERT INTO learning_session (id, resource_id, lesson_id, scope, mode, duration_minutes)
      VALUES ('rc-ses-lesson', 'rc-res', 'rc-lesson', 'lesson', 'flashcards', 25);
    INSERT INTO learning_session (id, resource_id, lesson_id, scope, mode, duration_minutes)
      VALUES ('rc-ses-global', NULL, NULL, 'global', 'flashcards', 7);
  `);
  const bytes = legacy.export();
  legacy.close();
  return bytes;
}

test('I8.1 fresh install and migrated legacy install build the same schema, table by table', async () => {
  await dbBridge.resetClean();
  const fresh = snapshotSchema(dbBridge.getDatabase());

  const legacyBytes = await buildLegacyDatabaseBytes();
  await dbBridge.importDatabase(legacyBytes);
  const migrated = snapshotSchema(dbBridge.getDatabase());

  // The migrations must also have preserved the legacy user rows.
  const kept = dbBridge.getDatabase().exec(
    "SELECT 'session', COUNT(*) FROM learning_session WHERE id = 'legacy-ses' " +
      "UNION ALL SELECT 'note', COUNT(*) FROM note WHERE id = 'legacy-note' " +
      "UNION ALL SELECT 'flashcard', COUNT(*) FROM flashcard WHERE id = 'legacy-fc' " +
      "UNION ALL SELECT 'practice_work', COUNT(*) FROM practice_work WHERE id = 'legacy-pw'"
  );
  for (const row of kept[0].values as any[][]) {
    assert.equal(Number(row[1]), 1, `Legacy row must survive migration: ${String(row[0])}`);
  }
  const deduped = dbBridge.getDatabase().exec(
    "SELECT id FROM knowledge_connection WHERE source_id = 'legacy-c1' AND target_id = 'legacy-c2'"
  );
  assert.equal(deduped[0].values.length, 1, 'The duplicate legacy triplet must be deduplicated');
  assert.equal(deduped[0].values[0][0], 'kc-legacy-aaa', 'Dedup keeps the lowest id');

  assertSchemasAgree(fresh, migrated);
});

test('I8.2 a database still carrying the retired session scope CHECK is rebuilt to the fresh schema', async () => {
  await dbBridge.resetClean();
  const fresh = snapshotSchema(dbBridge.getDatabase());

  const legacyBytes = await buildRetiredCheckDatabaseBytes();
  await dbBridge.importDatabase(legacyBytes);
  const migratedDb = dbBridge.getDatabase();
  const migrated = snapshotSchema(migratedDb);

  const scopes = migratedDb.exec('SELECT id, scope FROM learning_session ORDER BY id');
  assert.deepStrictEqual(
    scopes[0].values,
    [
      ['rc-ses-global', 'global'],
      ['rc-ses-lesson', 'lesson'],
      ['rc-ses-resource', 'resource']
    ],
    'The rebuild must preserve the declared scope of every session'
  );

  assertSchemasAgree(fresh, migrated);
});

test('I8.3 an empty persisted database boots onto the fresh schema', async () => {
  await dbBridge.resetClean();
  const fresh = snapshotSchema(dbBridge.getDatabase());

  // An empty SQLite file, as a brand-new install would persist before any
  // table exists. A separate bridge instance with stubbed storage reproduces
  // the boot path (`runInit` -> `applyMigrationsAndCompleteSchema`).
  const SQL = await initSqlJs();
  const empty = new SQL.Database();
  const emptyBytes = empty.export();
  empty.close();

  const bridge = new (dbBridge.constructor as any)();
  let savedStorage: Uint8Array | null = emptyBytes;
  bridge.saveToStorage = async (bytes: Uint8Array) => {
    savedStorage = bytes;
  };
  bridge.loadFromStorage = async () => savedStorage;

  const db = await bridge.init();
  assert.equal(bridge.getInitState(), 'ready');
  assertSchemasAgree(fresh, snapshotSchema(db));
});
