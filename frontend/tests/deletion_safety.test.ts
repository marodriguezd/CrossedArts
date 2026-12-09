import test from 'node:test';
import assert from 'node:assert/strict';
import { dbBridge } from '../src/db/sqliteBridge.ts';
import { dao } from '../src/db/dao.ts';
import { describeDestructiveAction } from '../src/services/domainLogic.ts';

/**
 * Deletion safety (audit point 8, I3/I4/I5):
 * - I3: deleting a course destroys its flashcards (CASCADE) — the confirm
 *   dialog must warn with the exact count instead of claiming they are kept.
 * - I4: books, imported documents / standalone resources and concepts get a
 *   delete path (DAO + UI entry points).
 * - I5: deleting a note or a flashcard prunes the graph connections that
 *   touched it, instead of leaving them dangling until the next graph mount.
 */

function sql(db: ReturnType<typeof dbBridge.getDatabase>, stmt: string, params: unknown[] = []): void {
  db.run(stmt, params as never[]);
}

async function seedCourse(db: ReturnType<typeof dbBridge.getDatabase>): Promise<void> {
  sql(db, `INSERT INTO learning_resource (id, title, description, category, status, type)
    VALUES ('del-course-1', 'Curso a borrar', '', 'General', 'NOT_STARTED', 'course')`);
  sql(db, `INSERT INTO course (id, instructor, difficulty, total_duration_minutes, total_lessons, completed_lessons)
    VALUES ('del-course-1', '', 'BEGINNER', 0, 1, 0)`);
  sql(db, `INSERT INTO module (id, course_id, title, order_index) VALUES ('del-mod-1', 'del-course-1', 'Módulo', 1)`);
  sql(db, `INSERT INTO lesson (id, module_id, title, order_index) VALUES ('del-les-1', 'del-mod-1', 'Lección', 1)`);
  sql(db, `INSERT INTO flashcard (id, resource_id, lesson_id, front, back) VALUES ('del-fc-1', 'del-course-1', 'del-les-1', 'P', 'R')`);
  sql(db, `INSERT INTO flashcard (id, resource_id, front, back) VALUES ('del-fc-2', 'del-course-1', 'P2', 'R2')`);
  sql(db, `INSERT INTO note (id, resource_id, title, content) VALUES ('del-n-1', 'del-course-1', 'Nota del curso', 'contenido')`);
  sql(db, `INSERT INTO practice_work (id, title, resource_id, kind, status) VALUES ('del-pw-1', 'Práctica', 'del-course-1', 'exercise', 'PLANNED')`);
  await dbBridge.persist();
}

async function cleanup(ids: { resources?: string[]; notes?: string[]; flashcards?: string[]; concepts?: string[]; practice?: string[] }): Promise<void> {
  const db = dbBridge.getDatabase();
  for (const id of ids.practice || []) sql(db, 'DELETE FROM practice_work WHERE id = ?', [id]);
  for (const id of ids.flashcards || []) sql(db, 'DELETE FROM flashcard WHERE id = ?', [id]);
  for (const id of ids.notes || []) sql(db, 'DELETE FROM note WHERE id = ?', [id]);
  for (const id of ids.concepts || []) sql(db, 'DELETE FROM concept WHERE id = ?', [id]);
  for (const id of ids.resources || []) {
    sql(db, 'DELETE FROM knowledge_connection WHERE source_id = ? OR target_id = ?', [id, id]);
    sql(db, 'DELETE FROM learning_resource WHERE id = ?', [id]);
  }
  await dbBridge.persist();
}

test('16.1 getCourseDeletionImpact counts what the course deletion removes and what survives', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  try {
    await seedCourse(db);
    const impact = await dao.getCourseDeletionImpact('del-course-1');
    assert.equal(impact.modules, 1);
    assert.equal(impact.lessons, 1);
    assert.equal(impact.flashcards, 2, 'las dos tarjetas ancladas al curso se destruyen con él');
    assert.equal(impact.notes, 1, 'la nota sobrevive, desvinculada');
    assert.equal(impact.practiceWork, 1, 'el trabajo práctico sobrevive, desvinculado');
  } finally {
    await cleanup({ resources: ['del-course-1'], notes: ['del-n-1'], flashcards: ['del-fc-1', 'del-fc-2'], practice: ['del-pw-1'] });
  }
});

test('16.2 deleteCourse destroys the flashcards but keeps the notes and practice work, unlinked', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  try {
    await seedCourse(db);
    await dao.deleteCourse('del-course-1');

    const courses = await dao.getCourses();
    assert.ok(!courses.some(c => c.id === 'del-course-1'));
    const cards = await dao.getFlashcards();
    assert.ok(!cards.some(c => c.id === 'del-fc-1' || c.id === 'del-fc-2'), 'CASCADE: las tarjetas del curso desaparecen con él');
    const note = await dao.getNoteById('del-n-1');
    assert.ok(note, 'SET NULL: la nota sobrevive al borrado del curso');
    assert.equal(note!.resource_id, undefined, '…pero pierde el vínculo');
    const work = await dao.getAllPracticeWork();
    const pw = work.find(w => w.id === 'del-pw-1');
    assert.ok(pw, 'SET NULL: el trabajo práctico sobrevive');
    assert.equal(pw!.resource_id, undefined, '…pero pierde el vínculo');
  } finally {
    await cleanup({ notes: ['del-n-1'], practice: ['del-pw-1'] });
  }
});

test('16.3 the course delete warning states the flashcard loss with its count, never that cards are kept', () => {
  const generic = describeDestructiveAction('delete-course', 'Curso X');
  assert.ok(generic.consequence.includes('Curso X'));
  assert.ok(generic.consequence.includes('SM-2'), 'advierte de la pérdida del progreso de repaso');
  assert.ok(!generic.consequence.includes('tarjetas asociadas se conservarán'), 'ya no afirma que las tarjetas se conserven');
  assert.ok(generic.consequence.includes('tarjetas de repaso'), 'dice explícitamente que las tarjetas se eliminan');
  assert.ok(generic.consequence.includes('notas'), 'sigue diciendo que las notas se conservan');

  const counted = describeDestructiveAction('delete-course', 'Curso X', 'es', { flashcards: 2 });
  assert.ok(counted.consequence.includes('2'), 'el aviso lleva el recuento exacto de tarjetas');
  assert.ok(counted.consequence.includes('SM-2'));
  assert.equal(counted.reversible, false);
});

test('16.4 deleteBook removes the book and its flashcards, keeps its notes unlinked, and refuses non-books', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  try {
    sql(db, `INSERT INTO learning_resource (id, title, description, category, status, type)
      VALUES ('del-book-1', 'Libro a borrar', '', 'Lecturas', 'NOT_STARTED', 'book')`);
    sql(db, `INSERT INTO book (id, author, page_count, current_page, reading_percentage) VALUES ('del-book-1', 'Autora', 100, 0, 0)`);
    sql(db, `INSERT INTO flashcard (id, resource_id, front, back) VALUES ('del-fc-b1', 'del-book-1', 'P', 'R')`);
    sql(db, `INSERT INTO note (id, resource_id, title, content) VALUES ('del-n-b1', 'del-book-1', 'Nota del libro', 'contenido')`);
    await dbBridge.persist();

    const impact = await dao.getResourceDeletionImpact('del-book-1');
    assert.equal(impact.flashcards, 1);
    assert.equal(impact.notes, 1);

    const res = await dao.deleteBook('del-book-1');
    assert.equal(res.success, true, res.error);
    assert.equal(await dao.getBookById('del-book-1'), null);
    const cards = await dao.getFlashcards();
    assert.ok(!cards.some(c => c.id === 'del-fc-b1'), 'las tarjetas del libro se destruyen con él');
    const note = await dao.getNoteById('del-n-b1');
    assert.ok(note, 'la nota sobrevive');
    assert.equal(note!.resource_id, undefined);

    // Un curso no es un libro: el borrado se rechaza y el curso sigue ahí.
    await seedCourse(db);
    const refused = await dao.deleteBook('del-course-1');
    assert.equal(refused.success, false);
    assert.ok(refused.error && refused.error.length > 0);
    assert.ok((await dao.getCourses()).some(c => c.id === 'del-course-1'));
  } finally {
    await cleanup({ resources: ['del-book-1', 'del-course-1'], notes: ['del-n-b1', 'del-n-1'], flashcards: ['del-fc-b1', 'del-fc-1', 'del-fc-2'], practice: ['del-pw-1'] });
  }
});

test('16.5 deleteResource removes an imported document and prunes its connections, keeping its notes', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  try {
    sql(db, `INSERT INTO learning_resource (id, title, description, category, status, source_path, type)
      VALUES ('del-doc-1', 'Documento a borrar', '', 'Documentos', 'NOT_STARTED', 'local://doc.pdf#sha256=abc', 'learning_resource')`);
    sql(db, `INSERT INTO note (id, resource_id, title, content) VALUES ('del-n-d1', 'del-doc-1', 'Fragmento', 'contenido')`);
    sql(db, `INSERT INTO knowledge_connection (id, source_id, target_id, connection_type, weight)
      VALUES ('del-kc-1', 'del-doc-1', 'cp1', 'related_to', 1)`);
    await dbBridge.persist();

    const impact = await dao.getResourceDeletionImpact('del-doc-1');
    assert.equal(impact.connections, 1);

    await dao.deleteResource('del-doc-1');
    const resources = await dao.getLearningResources();
    assert.ok(!resources.some(r => r.id === 'del-doc-1'));
    const note = await dao.getNoteById('del-n-d1');
    assert.ok(note, 'la nota sobrevive');
    assert.equal(note!.resource_id, undefined);
    const conns = await dao.getKnowledgeConnections();
    assert.ok(!conns.some(c => c.id === 'del-kc-1'), 'la conexión al documento se poda con el borrado');
  } finally {
    await cleanup({ notes: ['del-n-d1'] });
    const db2 = dbBridge.getDatabase();
    sql(db2, `DELETE FROM knowledge_connection WHERE id = 'del-kc-1'`);
    await dbBridge.persist();
  }
});

test('16.6 deleteConcept removes the concept, unlinks practice work and prunes its connections', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  try {
    sql(db, `INSERT INTO concept (id, name, description) VALUES ('del-cp-1', 'Concepto a borrar', '')`);
    sql(db, `INSERT INTO practice_work (id, title, concept_id, kind, status) VALUES ('del-pw-c1', 'Práctica del concepto', 'del-cp-1', 'exercise', 'PLANNED')`);
    sql(db, `INSERT INTO knowledge_connection (id, source_id, target_id, connection_type, weight)
      VALUES ('del-kc-2', 'del-cp-1', 'cp1', 'related_to', 1)`);
    await dbBridge.persist();

    await dao.deleteConcept('del-cp-1');
    assert.equal(await dao.getConceptById('del-cp-1'), null);
    const work = await dao.getAllPracticeWork();
    const pw = work.find(w => w.id === 'del-pw-c1');
    assert.ok(pw, 'el trabajo práctico sobrevive');
    assert.equal(pw!.concept_id, undefined, '…pero pierde el vínculo al concepto');
    const conns = await dao.getKnowledgeConnections();
    assert.ok(!conns.some(c => c.id === 'del-kc-2'), 'la conexión al concepto se poda');
    // Una conexión del seed que no tocaba al concepto sigue intacta.
    assert.ok(conns.some(c => c.id === 'kc1'), 'la poda no se lleva conexiones ajenas');
  } finally {
    await cleanup({ concepts: ['del-cp-1'], practice: ['del-pw-c1'] });
    const db2 = dbBridge.getDatabase();
    sql(db2, `DELETE FROM knowledge_connection WHERE id = 'del-kc-2'`);
    await dbBridge.persist();
  }
});

test('16.7 deleteNote prunes the graph connections that touched the note', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  try {
    await dao.addNote({ title: 'Nota con conexión', content: 'contenido' });
    const note = (await dao.getNotes()).find(n => n.title === 'Nota con conexión');
    assert.ok(note);
    sql(db, `INSERT INTO knowledge_connection (id, source_id, target_id, connection_type, weight)
      VALUES ('del-kc-3', ?, 'cp1', 'related_to', 1)`, [note!.id]);
    await dbBridge.persist();

    await dao.deleteNote(note!.id);
    assert.equal(await dao.getNoteById(note!.id), null);
    const conns = await dao.getKnowledgeConnections();
    assert.ok(!conns.some(c => c.id === 'del-kc-3'), 'la conexión a la nota borrada ya no cuelga');
    assert.ok(conns.some(c => c.id === 'kc1'), 'la poda no se lleva conexiones ajenas');
  } finally {
    const db2 = dbBridge.getDatabase();
    sql(db2, `DELETE FROM knowledge_connection WHERE id = 'del-kc-3'`);
    const leftover = (await dao.getNotes()).find(n => n.title === 'Nota con conexión');
    if (leftover) sql(db2, 'DELETE FROM note WHERE id = ?', [leftover.id]);
    await dbBridge.persist();
  }
});

test('16.8 deleteFlashcard prunes the graph connections that touched the card', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  try {
    const ids = await dao.createFlashcards([{ front: 'P', back: 'R' }]);
    assert.equal(ids.length, 1);
    sql(db, `INSERT INTO knowledge_connection (id, source_id, target_id, connection_type, weight)
      VALUES ('del-kc-4', ?, 'cp1', 'related_to', 1)`, [ids[0]]);
    await dbBridge.persist();

    const res = await dao.deleteFlashcard(ids[0]);
    assert.equal(res.success, true, res.error);
    const conns = await dao.getKnowledgeConnections();
    assert.ok(!conns.some(c => c.id === 'del-kc-4'), 'la conexión a la tarjeta borrada ya no cuelga');
    assert.ok(conns.some(c => c.id === 'kc1'), 'la poda no se lleva conexiones ajenas');
  } finally {
    const db2 = dbBridge.getDatabase();
    sql(db2, `DELETE FROM knowledge_connection WHERE id = 'del-kc-4'`);
    await dbBridge.persist();
  }
});

test('16.9 the book and resource delete warnings name the flashcard loss with its count', () => {
  const book = describeDestructiveAction('delete-book', 'Libro X', 'es', { flashcards: 3 });
  assert.ok(book.consequence.includes('Libro X'));
  assert.ok(book.consequence.includes('3'));
  assert.ok(book.consequence.includes('SM-2'));

  const resource = describeDestructiveAction('delete-resource', 'Doc X', 'es', { flashcards: 0 });
  assert.ok(resource.consequence.includes('0'), 'con cero tarjetas el aviso sigue siendo explícito');

  const concept = describeDestructiveAction('delete-concept', 'Concepto X');
  assert.ok(concept.consequence.includes('Concepto X'));
  assert.ok(concept.consequence.includes('grafo'));
  assert.equal(concept.reversible, false);
});
