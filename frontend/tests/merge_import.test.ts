/**
 * Merge import (add-only / merge) for JSON backups.
 *
 * The planner (`services/mergeImport.ts`) is pure: these tests drive it with
 * plain dumps. The write path (`importJsonBackupMerge`) runs against the
 * real seeded database like the export/import suite does, and every test
 * that mutates the DB restores the initial dump at the end.
 */
import test from 'node:test';
import assert from 'node:assert';
import { dbBridge } from '../src/db/sqliteBridge.ts';
import {
  generateJsonBackup,
  importJsonBackup,
  importJsonBackupMerge
} from '../src/db/exportImport.ts';
import {
  MERGE_TABLE_ORDER,
  planMergeBackup,
  isFlashcardMoreAdvanced,
  advancedFlashcardFields,
  type MergeBackupData
} from '../src/services/mergeImport.ts';
import { getDatabaseTables } from '../src/db/exportImport.ts';

function emptyDump(): MergeBackupData {
  const dump: MergeBackupData = {};
  for (const table of MERGE_TABLE_ORDER) dump[table] = [];
  return dump;
}

function baseLocal(): MergeBackupData {
  const dump = emptyDump();
  dump.learning_resource = [
    {
      id: 'res-1', title: 'Curso local', description: 'Local', cover_path: null,
      category: 'General', status: 'IN_PROGRESS', source_path: null, type: 'course',
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z'
    }
  ];
  dump.course = [
    { id: 'res-1', instructor: 'Ada', difficulty: 'BEGINNER', total_duration_minutes: 60, total_lessons: 2, completed_lessons: 1 }
  ];
  dump.module = [
    { id: 'mod-1', course_id: 'res-1', title: 'Módulo 1', order_index: 0 }
  ];
  dump.lesson = [
    {
      id: 'les-1', module_id: 'mod-1', title: 'Lección 1', content: 'Contenido local',
      order_index: 0, duration_minutes: 30, lesson_type: 'VIDEO', media_url: null, is_completed: 1
    }
  ];
  dump.note = [
    {
      id: 'note-1', resource_id: 'res-1', lesson_id: null, title: 'Nota local',
      content: 'Contenido local de la nota', tags: '', created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-02T00:00:00Z'
    }
  ];
  dump.flashcard = [
    {
      id: 'card-1', resource_id: 'res-1', lesson_id: null, front: 'Pregunta', back: 'Respuesta',
      card_type: 'standard', extra_data: null, repetition_count: 3, interval_days: 6,
      ease_factor: 2.5, due_date: '2026-02-01T00:00:00Z', last_reviewed: '2026-01-20T00:00:00Z'
    }
  ];
  dump.learning_session = [
    {
      id: 'ses-1', resource_id: 'res-1', lesson_id: null, scope: 'resource',
      started_at: '2026-01-10T10:00:00Z', ended_at: '2026-01-10T10:30:00Z',
      duration_minutes: 30, inactive_seconds: 0, mode: 'flashcards',
      cards_reviewed: 5, questions_answered: 0, correct_answers: 4, status: 'completed'
    }
  ];
  dump.concept = [{ id: 'con-1', name: 'Fotosíntesis', description: 'Proceso' }];
  dump.knowledge_connection = [
    { id: 'kc-1', source_id: 'con-1', target_id: 'res-1', connection_type: 'related_to', weight: 1.0 }
  ];
  return dump;
}

test('merge plan: table order covers exactly the registered database tables', () => {
  assert.deepEqual([...MERGE_TABLE_ORDER].sort(), [...getDatabaseTables()].sort());
});

test('merge plan: new rows are created, identical rows are skipped, nothing is deleted', () => {
  const local = baseLocal();
  const incoming = emptyDump();
  incoming.learning_resource = [
    { ...local.learning_resource[0] },
    {
      id: 'res-2', title: 'Curso nuevo', description: 'Nuevo', cover_path: null,
      category: 'General', status: 'NOT_STARTED', source_path: null, type: 'course',
      created_at: '2026-01-05T00:00:00Z', updated_at: '2026-01-05T00:00:00Z'
    }
  ];
  incoming.course = [
    { ...local.course[0] },
    { id: 'res-2', instructor: 'Grace', difficulty: 'BEGINNER', total_duration_minutes: 45, total_lessons: 1, completed_lessons: 0 }
  ];

  const plan = planMergeBackup(incoming, local, { mode: 'add-only' });
  const resources = plan.tables.find((entry) => entry.table === 'learning_resource')!;
  assert.deepEqual(resources.toCreate, ['res-2']);
  assert.deepEqual(resources.identical, ['res-1']);
  assert.deepEqual(resources.conflicts, []);
  assert.deepEqual(resources.orphans, []);
  assert.equal(plan.totalNew, 2);
  assert.equal(plan.totalConflicts, 0);
});

test('merge plan: a progress-only difference is not a conflict', () => {
  const local = baseLocal();
  const incoming = emptyDump();
  // Same lesson content, only is_completed differs: progress is never a conflict.
  incoming.lesson = [{ ...local.lesson[0], is_completed: 0 }];
  incoming.module = [{ ...local.module[0] }];
  incoming.course = [{ ...local.course[0] }];
  incoming.learning_resource = [{ ...local.learning_resource[0] }];

  const plan = planMergeBackup(incoming, local, { mode: 'add-only' });
  const lessons = plan.tables.find((entry) => entry.table === 'lesson')!;
  assert.deepEqual(lessons.identical, ['les-1']);
  assert.deepEqual(lessons.conflicts, []);
});

test('merge plan: same id with different content is a conflict and local wins', () => {
  const local = baseLocal();
  const incoming = emptyDump();
  incoming.note = [{ ...local.note[0], content: 'Contenido DISTINTO de la nota' }];
  incoming.learning_resource = [{ ...local.learning_resource[0] }];

  const plan = planMergeBackup(incoming, local, { mode: 'merge' });
  const notes = plan.tables.find((entry) => entry.table === 'note')!;
  assert.equal(notes.conflicts.length, 1);
  assert.equal(notes.conflicts[0].id, 'note-1');
  assert.equal(notes.conflicts[0].reason, 'content-differs');
  assert.deepEqual(notes.toCreate, []);
});

test('merge plan: conflicting note is duplicated as a copy in merge mode only', () => {
  const local = baseLocal();
  const incoming = emptyDump();
  incoming.note = [{ ...local.note[0], content: 'Contenido DISTINTO de la nota' }];
  incoming.learning_resource = [{ ...local.learning_resource[0] }];

  const withoutCopy = planMergeBackup(incoming, local, { mode: 'merge', copyConflicts: false });
  assert.equal(withoutCopy.totalCopies, 0);

  const withCopy = planMergeBackup(incoming, local, { mode: 'merge', copyConflicts: true });
  assert.equal(withCopy.totalCopies, 1);
  const notes = withCopy.tables.find((entry) => entry.table === 'note')!;
  assert.equal(notes.copies.length, 1);
  assert.ok(notes.copies[0].toId.startsWith('note-1--merge-'));
  assert.equal(notes.copies[0].row.content, 'Contenido DISTINTO de la nota');
  assert.equal(notes.conflicts[0].copiedTo, notes.copies[0].toId);

  // Copy ids are deterministic: planning twice yields the same copy id, so
  // merging the same backup twice cannot create a second copy.
  const again = planMergeBackup(incoming, local, { mode: 'merge', copyConflicts: true });
  assert.equal(
    again.tables.find((entry) => entry.table === 'note')!.copies[0].toId,
    notes.copies[0].toId
  );

  // Add-only mode never copies, even with the flag set.
  const addOnly = planMergeBackup(incoming, local, { mode: 'add-only', copyConflicts: true });
  assert.equal(addOnly.totalCopies, 0);
});

test('merge plan: a conflicting resource is deep-copied with its modules and lessons', () => {
  const local = baseLocal();
  const incoming = emptyDump();
  incoming.learning_resource = [{ ...local.learning_resource[0], title: 'Curso DISTINTO' }];
  incoming.course = [{ ...local.course[0] }];
  incoming.module = [{ ...local.module[0] }];
  incoming.lesson = [{ ...local.lesson[0] }];

  const plan = planMergeBackup(incoming, local, { mode: 'merge', copyConflicts: true });
  assert.ok(plan.totalCopies >= 4, `expected a resource + course + module + lesson copy, got ${plan.totalCopies}`);
  const resources = plan.tables.find((entry) => entry.table === 'learning_resource')!;
  const modules = plan.tables.find((entry) => entry.table === 'module')!;
  const lessons = plan.tables.find((entry) => entry.table === 'lesson')!;
  assert.equal(resources.copies.length, 1);
  assert.equal(modules.copies.length, 1);
  assert.equal(lessons.copies.length, 1);
  // The copied lesson belongs to the copied module, not to the original one.
  assert.equal(lessons.copies[0].row.module_id, modules.copies[0].toId);
  assert.equal(modules.copies[0].row.course_id, resources.copies[0].toId);
});

test('merge plan: sessions are union-only, never updated or deleted', () => {
  const local = baseLocal();
  const incoming = emptyDump();
  // Same session id with different stats: history must not be rewritten.
  incoming.learning_session = [
    { ...local.learning_session[0], duration_minutes: 999, correct_answers: 0 },
    {
      id: 'ses-2', resource_id: 'res-1', lesson_id: null, scope: 'resource',
      started_at: '2026-01-11T10:00:00Z', ended_at: '2026-01-11T10:10:00Z',
      duration_minutes: 10, inactive_seconds: 0, mode: 'flashcards',
      cards_reviewed: 2, questions_answered: 0, correct_answers: 2, status: 'completed'
    }
  ];
  incoming.learning_resource = [{ ...local.learning_resource[0] }];

  const plan = planMergeBackup(incoming, local, { mode: 'merge' });
  const sessions = plan.tables.find((entry) => entry.table === 'learning_session')!;
  assert.deepEqual(sessions.toCreate, ['ses-2']);
  assert.deepEqual(sessions.identical, ['ses-1']);
  assert.deepEqual(sessions.conflicts, []);
  assert.deepEqual(sessions.updated, []);
});

test('merge plan: flashcards advance only forward, never regress', () => {
  const local = baseLocal();
  const incoming = emptyDump();
  const advanced = {
    ...local.flashcard[0],
    repetition_count: 5,
    interval_days: 12,
    due_date: '2026-03-01T00:00:00Z',
    last_reviewed: '2026-02-10T00:00:00Z'
  };
  const regressed = {
    ...local.flashcard[0],
    repetition_count: 1,
    interval_days: 1,
    due_date: '2026-01-05T00:00:00Z',
    last_reviewed: '2026-01-05T00:00:00Z'
  };
  assert.ok(isFlashcardMoreAdvanced(advanced, local.flashcard[0]));
  assert.ok(!isFlashcardMoreAdvanced(regressed, local.flashcard[0]));
  assert.ok(!isFlashcardMoreAdvanced(local.flashcard[0], local.flashcard[0]));

  // Ease factor is clamped to the SM-2 floor of 1.30.
  assert.equal(advancedFlashcardFields({ ...advanced, ease_factor: 1.1 }).ease_factor, 1.3);

  incoming.flashcard = [advanced];
  incoming.learning_resource = [{ ...local.learning_resource[0] }];
  const merged = planMergeBackup(incoming, local, { mode: 'merge' });
  assert.deepEqual(
    merged.tables.find((entry) => entry.table === 'flashcard')!.updated,
    ['card-1']
  );
  const addOnly = planMergeBackup(incoming, local, { mode: 'add-only' });
  assert.deepEqual(
    addOnly.tables.find((entry) => entry.table === 'flashcard')!.updated,
    []
  );
  assert.deepEqual(
    addOnly.tables.find((entry) => entry.table === 'flashcard')!.identical,
    ['card-1']
  );

  incoming.flashcard = [regressed];
  const noRegress = planMergeBackup(incoming, local, { mode: 'merge' });
  assert.deepEqual(
    noRegress.tables.find((entry) => entry.table === 'flashcard')!.updated,
    []
  );
});

test('merge plan: orphans are reported and never inserted, transitively', () => {
  const local = baseLocal();
  const incoming = emptyDump();
  // A course whose resource exists nowhere, and a module under it: both orphans.
  incoming.course = [
    { id: 'res-ghost', instructor: 'Nadie', difficulty: 'BEGINNER', total_duration_minutes: 0, total_lessons: 0, completed_lessons: 0 }
  ];
  incoming.module = [
    { id: 'mod-ghost', course_id: 'res-ghost', title: 'Módulo fantasma', order_index: 0 }
  ];
  incoming.lesson = [
    {
      id: 'les-ghost', module_id: 'mod-ghost', title: 'Lección fantasma', content: null,
      order_index: 0, duration_minutes: 0, lesson_type: 'VIDEO', media_url: null, is_completed: 0
    }
  ];

  const plan = planMergeBackup(incoming, local, { mode: 'add-only' });
  assert.equal(plan.totalOrphans, 3);
  assert.deepEqual(
    plan.tables.find((entry) => entry.table === 'module')!.orphans.map((orphan) => orphan.id),
    ['mod-ghost']
  );
  assert.deepEqual(
    plan.tables.find((entry) => entry.table === 'lesson')!.orphans.map((orphan) => orphan.id),
    ['les-ghost']
  );
  assert.equal(plan.totalNew, 0);
});

test('merge plan: a flashcard without resource_id is merged, not orphaned (B1)', () => {
  const local = baseLocal();
  const incoming = emptyDump();
  const cardFields = {
    card_type: 'standard', extra_data: null, repetition_count: 0, interval_days: 1,
    ease_factor: 2.5, due_date: '2026-02-01T00:00:00Z', last_reviewed: null
  };
  incoming.flashcard = [
    // Lesson-scoped: valid lesson anchor, no resource anchor.
    {
      id: 'card-lesson', resource_id: null, lesson_id: 'les-1',
      front: 'Pregunta de lección', back: 'Respuesta', ...cardFields
    },
    // Standalone: no anchors at all.
    {
      id: 'card-standalone', resource_id: null, lesson_id: null,
      front: 'Pregunta suelta', back: 'Respuesta', ...cardFields
    },
    // Ghost resource: still an orphan.
    {
      id: 'card-ghost', resource_id: 'res-ghost', lesson_id: null,
      front: 'Pregunta fantasma', back: 'Respuesta', ...cardFields
    }
  ];

  const plan = planMergeBackup(incoming, local, { mode: 'add-only' });
  const flashcards = plan.tables.find((entry) => entry.table === 'flashcard')!;
  assert.deepEqual(flashcards.toCreate, ['card-lesson', 'card-standalone']);
  assert.deepEqual(
    flashcards.orphans.map((orphan) => orphan.id),
    ['card-ghost']
  );
  assert.equal(plan.totalOrphans, 1);
});

test('merge plan: a conflicting flashcard whose resource was deep-copied attaches to the copy', () => {
  const local = baseLocal();
  const incoming = emptyDump();
  // The resource conflicts (different title) and is deep-copied; the
  // flashcard conflicts too (different front). The flashcard copy must
  // point at the copied resource, not be dropped.
  incoming.learning_resource = [
    { ...local.learning_resource[0], title: 'Curso entrante DISTINTO' }
  ];
  incoming.flashcard = [
    {
      ...local.flashcard[0],
      front: 'Pregunta entrante DISTINTA'
    }
  ];

  const plan = planMergeBackup(incoming, local, { mode: 'merge', copyConflicts: true });
  const resources = plan.tables.find((entry) => entry.table === 'learning_resource')!;
  assert.equal(resources.copies.length, 1);
  const resourceCopyId = resources.copies[0].toId;
  const flashcards = plan.tables.find((entry) => entry.table === 'flashcard')!;
  assert.equal(flashcards.copies.length, 1);
  assert.equal(flashcards.copies[0].row.resource_id, resourceCopyId);
});

test('merge plan: concept merges by name, connection by triple', () => {
  const local = baseLocal();
  const incoming = emptyDump();
  // Same concept name under a different id, same description: identical.
  incoming.concept = [{ id: 'con-2', name: 'Fotosíntesis', description: 'Proceso' }];
  // Same triple under a different id, same weight: identical.
  incoming.knowledge_connection = [
    { id: 'kc-2', source_id: 'con-1', target_id: 'res-1', connection_type: 'related_to', weight: 1.0 }
  ];

  const plan = planMergeBackup(incoming, local, { mode: 'add-only' });
  assert.deepEqual(
    plan.tables.find((entry) => entry.table === 'concept')!.identical,
    ['con-2']
  );
  assert.deepEqual(
    plan.tables.find((entry) => entry.table === 'knowledge_connection')!.identical,
    ['kc-2']
  );

  // Same name, different description: conflict, local wins, no copy (UNIQUE name).
  incoming.concept = [{ id: 'con-2', name: 'Fotosíntesis', description: 'Otra descripción' }];
  const conflicted = planMergeBackup(incoming, local, { mode: 'merge', copyConflicts: true });
  const concepts = conflicted.tables.find((entry) => entry.table === 'concept')!;
  assert.equal(concepts.conflicts.length, 1);
  assert.equal(concepts.conflicts[0].reason, 'name-taken');
  assert.equal(concepts.copies.length, 0);

  // Same triple, different weight: conflict, local wins, no copy (UNIQUE triple).
  incoming.knowledge_connection = [
    { id: 'kc-2', source_id: 'con-1', target_id: 'res-1', connection_type: 'related_to', weight: 2.5 }
  ];
  const tripleConflict = planMergeBackup(incoming, local, { mode: 'merge', copyConflicts: true });
  const connections = tripleConflict.tables.find((entry) => entry.table === 'knowledge_connection')!;
  assert.equal(connections.conflicts.length, 1);
  assert.equal(connections.conflicts[0].reason, 'triple-taken');
  assert.equal(connections.copies.length, 0);
});

test('importJsonBackupMerge: inserts a new hierarchy in FK order and is idempotent', async () => {
  await dbBridge.init();
  const initialDump = generateJsonBackup();
  try {
    const incoming = JSON.parse(JSON.stringify(initialDump)) as Record<string, any[]>;
    (incoming.learning_resource as any[]).push({
      id: 'merge-res', title: 'Curso fusionado', description: null, cover_path: null,
      category: 'General', status: 'NOT_STARTED', source_path: null, type: 'course',
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z'
    });
    (incoming.course as any[]).push({
      id: 'merge-res', instructor: 'Test', difficulty: 'BEGINNER',
      total_duration_minutes: 30, total_lessons: 1, completed_lessons: 0
    });
    (incoming.module as any[]).push({
      id: 'merge-mod', course_id: 'merge-res', title: 'Módulo fusionado', order_index: 0
    });
    (incoming.lesson as any[]).push({
      id: 'merge-les', module_id: 'merge-mod', title: 'Lección fusionada', content: 'Hola',
      order_index: 0, duration_minutes: 10, lesson_type: 'VIDEO', media_url: null, is_completed: 0
    });
    (incoming.learning_session as any[]).push({
      id: 'merge-ses', resource_id: 'merge-res', lesson_id: null, scope: 'resource',
      started_at: '2026-01-12T10:00:00Z', ended_at: '2026-01-12T10:20:00Z',
      duration_minutes: 20, inactive_seconds: 0, mode: 'flashcards',
      cards_reviewed: 3, questions_answered: 0, correct_answers: 3, status: 'completed'
    });

    const first = await importJsonBackupMerge(incoming, { mode: 'add-only' });
    assert.equal(first.created, 5);
    assert.equal(first.conflicts, 0);
    assert.equal(first.orphans, 0);

    const db = dbBridge.getDatabase();
    assert.equal(db.exec("SELECT title FROM lesson WHERE id = 'merge-les'")[0].values[0][0], 'Lección fusionada');

    // Second merge of the same backup creates nothing: idempotent.
    const second = await importJsonBackupMerge(incoming, { mode: 'add-only' });
    assert.equal(second.created, 0);
    assert.ok(second.skipped > 0);
  } finally {
    await importJsonBackup(initialDump);
  }
});

test('importJsonBackupMerge: a flashcard without resource_id is inserted, not dropped (B1)', async () => {
  await dbBridge.init();
  const initialDump = generateJsonBackup();
  try {
    const incoming = JSON.parse(JSON.stringify(initialDump)) as Record<string, any[]>;
    (incoming.flashcard as any[]).push({
      id: 'card-standalone', resource_id: null, lesson_id: null,
      front: 'Pregunta suelta', back: 'Respuesta',
      card_type: 'standard', extra_data: null, repetition_count: 0, interval_days: 1,
      ease_factor: 2.5, due_date: '2026-02-01T00:00:00Z', last_reviewed: null
    });

    const first = await importJsonBackupMerge(incoming, { mode: 'add-only' });
    assert.equal(first.created, 1);
    assert.equal(first.orphans, 0);

    const db = dbBridge.getDatabase();
    const rows = db.exec("SELECT front, resource_id FROM flashcard WHERE id = 'card-standalone'");
    assert.equal(rows[0].values[0][0], 'Pregunta suelta');
    assert.equal(rows[0].values[0][1], null);

    // Second merge of the same backup creates nothing: idempotent.
    const second = await importJsonBackupMerge(incoming, { mode: 'add-only' });
    assert.equal(second.created, 0);
    assert.ok(second.skipped > 0);
  } finally {
    await importJsonBackup(initialDump);
  }
});

test('importJsonBackupMerge: local content wins a conflict and is never overwritten', async () => {
  await dbBridge.init();
  const initialDump = generateJsonBackup();
  try {
    const db = dbBridge.getDatabase();
    const existing = db.exec('SELECT id, title, content FROM note LIMIT 1');
    assert.ok(existing.length && existing[0].values.length > 0, 'seed must contain at least one note');
    const noteId = String(existing[0].values[0][0]);
    const originalTitle = String(existing[0].values[0][1]);
    const originalContent = String(existing[0].values[0][2]);

    const incoming = JSON.parse(JSON.stringify(initialDump)) as Record<string, any[]>;
    const incomingNote = (incoming.note as any[]).find((row) => row.id === noteId);
    assert.ok(incomingNote, 'incoming dump must contain the note');
    incomingNote.content = 'Contenido entrante DISTINTO que no debe ganar';

    const result = await importJsonBackupMerge(incoming, { mode: 'merge' });
    assert.equal(result.conflicts, 1);
    assert.equal(result.created, 0);

    const after = db.exec(`SELECT title, content FROM note WHERE id = '${noteId}'`);
    assert.equal(String(after[0].values[0][0]), originalTitle);
    assert.equal(String(after[0].values[0][1]), originalContent);
  } finally {
    await importJsonBackup(initialDump);
  }
});

test('importJsonBackupMerge: invalid backup is rejected before anything is written', async () => {
  await dbBridge.init();
  const initialDump = generateJsonBackup();
  const before = dbBridge.getDatabase().exec('SELECT COUNT(*) FROM learning_resource')[0].values[0][0];
  await assert.rejects(
    async () => {
      await importJsonBackupMerge('not-an-object' as any, { mode: 'merge' });
    },
    /no tiene un formato válido/
  );
  const after = dbBridge.getDatabase().exec('SELECT COUNT(*) FROM learning_resource')[0].values[0][0];
  assert.equal(after, before);

  // An orphan hierarchy is reported and nothing is inserted.
  try {
    const incoming = JSON.parse(JSON.stringify(initialDump)) as Record<string, any[]>;
    (incoming.module as any[]).push({
      id: 'orphan-mod', course_id: 'curso-inexistente', title: 'Huérfano', order_index: 0
    });
    const result = await importJsonBackupMerge(incoming, { mode: 'add-only' });
    assert.equal(result.orphans, 1);
    const db = dbBridge.getDatabase();
    assert.equal(db.exec("SELECT * FROM module WHERE id = 'orphan-mod'").length, 0);
  } finally {
    await importJsonBackup(initialDump);
  }
});
