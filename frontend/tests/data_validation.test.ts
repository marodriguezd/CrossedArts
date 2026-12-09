/**
 * Point 7 of the audit list (data I1/I2/I3).
 *
 * I1: `validateJsonBackup()` checked shape only. It now validates content:
 * duplicate ids, missing / NULL NOT NULL fields, wrong-typed values and
 * invalid enums are rejected before anything is written, and the error
 * names the table, the row and the column.
 *
 * I2: a replace-all restore is TOTAL: tables the payload does not carry are
 * emptied (and reported), never silently mixed with old rows.
 *
 * I3: a NULL timestamp no longer breaks the read of its whole table: the
 * mappers fall back to '' (session mode/status to their defaults).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { dbBridge } from '../src/db/sqliteBridge.ts';
import { dao } from '../src/db/dao.ts';
import {
  generateJsonBackup,
  importJsonBackup,
  importJsonBackupMerge,
  validateJsonBackup,
  getDatabaseTables
} from '../src/db/exportImport.ts';
import { toMergePreview, planMergeBackup } from '../src/services/mergeImport.ts';
import { mapNoteRow, mapFlashcardRow, mapLearningSessionRow } from '../src/db/dao/sqlRows.ts';

async function countRows(table: string): Promise<number> {
  const db = dbBridge.getDatabase();
  const res = db.exec(`SELECT COUNT(*) FROM ${table}`);
  return Number(res[0].values[0][0]);
}

function cloneDump(): Record<string, any[]> {
  return JSON.parse(JSON.stringify(generateJsonBackup())) as Record<string, any[]>;
}

// ---------------------------------------------------------------------------
// I1: content validation
// ---------------------------------------------------------------------------

test('I1: a valid backup still validates, including after a JSON roundtrip', async () => {
  await dbBridge.init();
  const dump = generateJsonBackup();
  assert.equal(validateJsonBackup(dump).valid, true);
  const roundtripped = JSON.parse(JSON.stringify(dump));
  assert.equal(validateJsonBackup(roundtripped).valid, true, 'El volcado propio debe seguir siendo válido');
});

test('I1: duplicate ids in one table are rejected and the error names the id and table', async () => {
  await dbBridge.init();
  const dump = cloneDump();
  const existing = dump.note[0];
  assert.ok(existing, 'La semilla debe contener al menos una nota');
  dump.note.push({ ...existing });

  const validation = validateJsonBackup(dump);
  assert.equal(validation.valid, false);
  assert.ok(validation.error!.includes('note'), 'El error nombra la tabla');
  assert.ok(validation.error!.includes(String(existing.id)), 'El error nombra el id duplicado');
});

test('I1: a missing NOT NULL field is rejected and names the column', async () => {
  await dbBridge.init();
  const dump = cloneDump();
  const { title, ...noteWithoutTitle } = dump.note[0] as Record<string, unknown>;
  void title;
  dump.note.push({ ...noteWithoutTitle, id: 'note-sin-titulo' });

  const validation = validateJsonBackup(dump);
  assert.equal(validation.valid, false);
  assert.ok(validation.error!.includes('note'), 'El error nombra la tabla');
  assert.ok(validation.error!.includes('title'), 'El error nombra la columna que falta');
});

test('I1: an explicit NULL in a NOT NULL field is rejected', async () => {
  await dbBridge.init();
  const dump = cloneDump();
  dump.flashcard.push({
    id: 'card-frente-nulo', resource_id: null, lesson_id: null,
    front: null, back: 'Respuesta', card_type: 'standard', extra_data: null,
    repetition_count: 0, interval_days: 1, ease_factor: 2.5,
    due_date: '2026-02-01T00:00:00Z', last_reviewed: null
  });

  const validation = validateJsonBackup(dump);
  assert.equal(validation.valid, false);
  assert.ok(validation.error!.includes('flashcard'), 'El error nombra la tabla');
  assert.ok(validation.error!.includes('front'), 'El error nombra la columna en NULL');
});

test('I1: wrong-typed values are rejected and name the column', async () => {
  await dbBridge.init();

  const withStringNumber = cloneDump();
  withStringNumber.course.push({
    id: 'c-tipo-malo', instructor: 'Test', difficulty: 'BEGINNER',
    total_duration_minutes: '60', total_lessons: 0, completed_lessons: 0
  });
  const first = validateJsonBackup(withStringNumber);
  assert.equal(first.valid, false, 'Un número como texto debe rechazarse');
  assert.ok(first.error!.includes('course'));
  assert.ok(first.error!.includes('total_duration_minutes'));

  const withNumberTitle = cloneDump();
  withNumberTitle.note.push({
    id: 'note-titulo-numero', resource_id: null, lesson_id: null,
    title: 42, content: 'Contenido', tags: null,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z'
  });
  const second = validateJsonBackup(withNumberTitle);
  assert.equal(second.valid, false, 'Un título numérico debe rechazarse');
  assert.ok(second.error!.includes('title'));
});

test('I1: a numeric id is rejected', async () => {
  await dbBridge.init();
  const dump = cloneDump();
  dump.note.push({
    id: 123, resource_id: null, lesson_id: null, title: 'Título', content: 'Contenido',
    tags: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z'
  });
  assert.equal(validateJsonBackup(dump).valid, false, 'El id debe ser texto, no número');
});

test('I1: an invalid session scope enum is rejected, a missing scope is still derived', async () => {
  await dbBridge.init();
  const initialDump = generateJsonBackup();

  const badScope = cloneDump();
  badScope.learning_session.push({
    id: 'ses-ambito-malo', resource_id: null, lesson_id: null, scope: 'banana',
    started_at: '2026-01-12T10:00:00Z', ended_at: '2026-01-12T10:20:00Z',
    duration_minutes: 20, inactive_seconds: 0, mode: 'flashcards',
    cards_reviewed: 0, questions_answered: 0, correct_answers: 0, status: 'completed'
  });
  const validation = validateJsonBackup(badScope);
  assert.equal(validation.valid, false, 'Un ámbito no válido debe rechazarse');
  assert.ok(validation.error!.includes('learning_session'));
  assert.ok(validation.error!.includes('scope'));

  // Legacy backup: a session without scope is still valid, and the scope is
  // derived from the anchors on import (existing behaviour, kept).
  try {
    const noScope = cloneDump();
    const resourceId = String((generateJsonBackup().learning_resource[0] as any).id);
    noScope.learning_session.push({
      id: 'ses-sin-ambito', resource_id: resourceId, lesson_id: null,
      started_at: '2026-01-12T10:00:00Z', ended_at: '2026-01-12T10:20:00Z',
      duration_minutes: 20, inactive_seconds: 0, mode: 'flashcards',
      cards_reviewed: 0, questions_answered: 0, correct_answers: 0, status: 'completed'
    });
    assert.equal(validateJsonBackup(noScope).valid, true, 'Una sesión sin ámbito sigue siendo válida');
    await importJsonBackup(noScope);
    const db = dbBridge.getDatabase();
    const stored = db.exec("SELECT scope FROM learning_session WHERE id = 'ses-sin-ambito'");
    assert.equal(stored[0].values[0][0], 'resource', 'El ámbito se deriva del ancla al importar');
  } finally {
    await importJsonBackup(initialDump);
  }
});

test('I1: importJsonBackup refuses a duplicate-id payload without deleting existing rows', async () => {
  await dbBridge.init();
  const before = await countRows('note');
  assert.ok(before > 0, 'Hay notas de demostración');

  const dump = cloneDump();
  dump.note.push({ ...dump.note[0] });

  await assert.rejects(
    async () => importJsonBackup(dump),
    /repetido/,
    'La importación debe fallar con el error de id duplicado'
  );
  assert.equal(await countRows('note'), before, 'Ninguna fila debe eliminarse tras un rechazo');
});

test('I1: merge import rejects a duplicate-id payload too (shared validation)', async () => {
  await dbBridge.init();
  const before = await countRows('note');
  const dump = cloneDump();
  dump.note.push({ ...dump.note[0] });

  await assert.rejects(
    async () => importJsonBackupMerge(dump, { mode: 'add-only' }),
    /repetido/,
    'La fusión comparte la validación de contenido del restore'
  );
  assert.equal(await countRows('note'), before, 'Ninguna fila debe cambiar tras un rechazo');
});

// ---------------------------------------------------------------------------
// I2: total replace semantics
// ---------------------------------------------------------------------------

test('I2: a replace restore empties tables the backup does not carry', async () => {
  await dbBridge.init();
  const initialDump = generateJsonBackup();
  const db = dbBridge.getDatabase();
  // learning_goal is a leaf table: nothing references it, so omitting it
  // from the payload is a clean partial-restore case (omitting `concept`
  // while practice-work rows point at concepts would fail the FK check
  // instead — a loud failure, covered by the comment on importJsonBackup).
  db.run(
    "INSERT INTO learning_goal (id, title, description, kind, resource_id, target_value, " +
    "target_date, status) VALUES ('goal-i2', 'Meta I2', 'Solo para esta prueba', 'course', NULL, NULL, NULL, 'active')"
  );
  assert.ok((await countRows('learning_goal')) > 0, 'Hay metas antes del restore');

  try {
    const partial = cloneDump();
    delete partial.learning_goal;
    const result = await importJsonBackup(partial);
    assert.equal(await countRows('learning_goal'), 0, 'La tabla ausente del respaldo queda vacía');
    assert.ok(result.clearedTables.includes('learning_goal'), 'El restore informa de las tablas vaciadas');
  } finally {
    await importJsonBackup(initialDump);
  }
});

test('I2: a table present but empty in the payload is emptied, but only absent tables are reported as cleared', async () => {
  await dbBridge.init();
  const initialDump = generateJsonBackup();
  try {
    // learning_goal present but empty: emptied, yet NOT reported — the
    // payload declared it empty, so nothing was cleared "although the
    // backup did not contain it". media_asset is absent AND empty locally:
    // emptied (nothing to delete) but likewise not reported.
    const partial = cloneDump();
    partial.learning_goal = [];
    delete partial.media_asset;
    const result = await importJsonBackup(partial);
    assert.equal(await countRows('learning_goal'), 0, 'La tabla presente y vacía se vacía');
    assert.ok(!result.clearedTables.includes('learning_goal'), 'Una tabla declarada vacía no se informa como vaciada');
    assert.ok(!result.clearedTables.includes('media_asset'), 'Una tabla vacía no se informa como vaciada');
  } finally {
    await importJsonBackup(initialDump);
  }
});

test('I2: a payload whose rows dangle from an omitted table fails loudly and rolls back', async () => {
  await dbBridge.init();
  const before = await countRows('practice_work');
  assert.ok(before > 0, 'Hay trabajo práctico de demostración');
  // practice_work rows point at concepts; omitting `concept` leaves them
  // dangling, so the restore must refuse instead of mixing silently.
  const partial = cloneDump();
  delete partial.concept;
  await assert.rejects(
    async () => importJsonBackup(partial),
    /incompatibles/,
    'La restauración debe fallar con el error de referencias incompatibles'
  );
  assert.equal(await countRows('practice_work'), before, 'Nada debe cambiar tras un rechazo');
  assert.ok((await countRows('concept')) > 0, 'Los conceptos siguen intactos tras el rollback');
});

test('I2: the merge preview names the tables a replace would empty', async () => {
  await dbBridge.init();
  const local = generateJsonBackup();
  const incoming = cloneDump();
  const plan = planMergeBackup(incoming, local, { mode: 'add-only' });
  const preview = toMergePreview(plan, 'backup.json', 'replace', ['concept', 'note']);
  assert.deepEqual(preview.replaceClearsTables, ['concept', 'note']);
  const additive = toMergePreview(plan, 'backup.json', 'add-only');
  assert.deepEqual(additive.replaceClearsTables, [], 'Los modos aditivos no vacían tablas');
});

// ---------------------------------------------------------------------------
// I3: NULL timestamps must not break table reads
// ---------------------------------------------------------------------------

test('I3: the row mappers tolerate NULL timestamps directly', () => {
  const note = mapNoteRow(['n1', null, null, 'Título', 'Contenido', null, null, null]);
  assert.equal(note.created_at, '');
  assert.equal(note.updated_at, '');

  const card = mapFlashcardRow([
    'c1', null, 'Pregunta', 'Respuesta', 0, 1, 2.5, null, null, null, 'standard', null
  ]);
  assert.equal(card.due_date, '');

  const session = mapLearningSessionRow([
    's1', null, null, null, 0, 0, null, 0, 0, 0, null, null, null, null, 'global'
  ]);
  assert.equal(session.started_at, '');
  assert.equal(session.mode, 'flashcards', 'Un modo NULL degrada al valor por defecto');
  assert.equal(session.status, 'completed', 'Un estado NULL degrada al valor por defecto');
});

test('I3: a note with NULL timestamps still reads through the DAO', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  db.run(
    "INSERT INTO note (id, resource_id, lesson_id, title, content, tags, created_at, updated_at) " +
    "VALUES ('note-null-ts', NULL, NULL, 'Nota sin fechas', 'Contenido', NULL, NULL, NULL)"
  );
  try {
    const notes = await dao.getNotes();
    const found = notes.find((note) => note.id === 'note-null-ts');
    assert.ok(found, 'La nota debe leerse aunque sus fechas sean NULL');
    assert.equal(found.created_at, '');
    assert.equal(found.updated_at, '');
  } finally {
    db.run("DELETE FROM note WHERE id = 'note-null-ts'");
    await dbBridge.persist();
  }
});

test('I3: a session with NULL started_at, mode and status still reads', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  db.run(
    "INSERT INTO learning_session (id, resource_id, lesson_id, scope, started_at, ended_at, " +
    "duration_minutes, inactive_seconds, mode, cards_reviewed, questions_answered, " +
    "correct_answers, status) VALUES ('ses-null-ts', NULL, NULL, 'global', NULL, NULL, " +
    "0, 0, NULL, 0, 0, 0, NULL)"
  );
  try {
    const session = await dao.getStudySessionById('ses-null-ts');
    assert.ok(session, 'La sesión debe leerse aunque sus fechas y estado sean NULL');
    assert.equal(session.started_at, '');
    assert.equal(session.mode, 'flashcards');
    assert.equal(session.status, 'completed');
  } finally {
    db.run("DELETE FROM learning_session WHERE id = 'ses-null-ts'");
    await dbBridge.persist();
  }
});

test('I3: a flashcard with NULL due_date still reads', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  db.run(
    "INSERT INTO flashcard (id, resource_id, lesson_id, front, back, card_type, extra_data, " +
    "repetition_count, interval_days, ease_factor, due_date, last_reviewed) " +
    "VALUES ('card-null-ts', NULL, NULL, 'Pregunta', 'Respuesta', 'standard', NULL, 0, 1, 2.5, NULL, NULL)"
  );
  try {
    const cards = await dao.getFlashcards();
    const found = cards.find((card) => card.id === 'card-null-ts');
    assert.ok(found, 'La tarjeta debe leerse aunque su fecha de repaso sea NULL');
    assert.equal(found.due_date, '');
    // The due queue itself must not throw either.
    const due = await dao.getDueFlashcards();
    assert.ok(Array.isArray(due));
  } finally {
    db.run("DELETE FROM flashcard WHERE id = 'card-null-ts'");
    await dbBridge.persist();
  }
});
