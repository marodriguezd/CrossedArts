import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { dbBridge } from '../src/db/sqliteBridge.ts';
import { dao } from '../src/db/dao.ts';
import { PracticeWorkValidationError } from '../src/db/dao/practiceWork.ts';
import type { PracticeChecklistItem, PracticeWork } from '../src/types/models.ts';

const COURSE_ID = 'minor-pw-course';
const MODULE_ID = 'minor-pw-module';
const LESSON_ID = 'minor-pw-lesson';
const CONCEPT_ID = 'minor-pw-concept';

/** Real anchors for the DAO existence checks; created once per test (idempotent). */
async function ensureFixtures(): Promise<void> {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  db.run("INSERT OR IGNORE INTO learning_resource (id, title, type) VALUES (?, ?, 'course')", [
    COURSE_ID,
    'Curso de pruebas DAO'
  ]);
  db.run('INSERT OR IGNORE INTO course (id) VALUES (?)', [COURSE_ID]);
  db.run('INSERT OR IGNORE INTO module (id, course_id, title) VALUES (?, ?, ?)', [
    MODULE_ID,
    COURSE_ID,
    'Módulo de pruebas DAO'
  ]);
  db.run('INSERT OR IGNORE INTO lesson (id, module_id, title) VALUES (?, ?, ?)', [
    LESSON_ID,
    MODULE_ID,
    'Lección de pruebas DAO'
  ]);
  db.run('INSERT OR IGNORE INTO concept (id, name) VALUES (?, ?)', [
    CONCEPT_ID,
    'Concepto de pruebas DAO'
  ]);
  await dbBridge.persist();
}

async function countPracticeWork(): Promise<number> {
  return (await dao.getAllPracticeWork()).length;
}

/** Runs a DAO write that must fail validation; returns the typed error. */
async function expectValidationError(
  promise: Promise<unknown>
): Promise<PracticeWorkValidationError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  assert.ok(
    caught instanceof PracticeWorkValidationError,
    `Se esperaba PracticeWorkValidationError, se obtuvo: ${caught instanceof Error ? caught.message : String(caught)}`
  );
  assert.ok(caught.message.length > 0, 'El error de validación debe explicar el problema');
  return caught;
}

async function createValidWork(overrides: Partial<PracticeWork> = {}): Promise<string> {
  return dao.addPracticeWork({
    title: 'Trabajo válido de pruebas',
    resource_id: COURSE_ID,
    kind: 'exercise',
    status: 'PLANNED',
    ...overrides
  });
}

async function deleteWork(id: string): Promise<void> {
  await dao.deletePracticeWork(id);
}

test('minor-pw.1 create rejects a blank title and writes nothing', async () => {
  await ensureFixtures();
  const before = await countPracticeWork();
  await expectValidationError(dao.addPracticeWork({ title: '', resource_id: COURSE_ID }));
  await expectValidationError(dao.addPracticeWork({ title: '   ', resource_id: COURSE_ID }));
  await expectValidationError(dao.addPracticeWork({ resource_id: COURSE_ID }));
  assert.equal(await countPracticeWork(), before, 'Un rechazo no debe escribir nada');
});

test('minor-pw.2 create rejects a self-rating outside 0–5 and accepts the bounds', async () => {
  await ensureFixtures();
  const before = await countPracticeWork();
  for (const rating of [-1, 6, Number.NaN, Number.POSITIVE_INFINITY, '4' as unknown as number]) {
    await expectValidationError(
      dao.addPracticeWork({
        title: 'Nota fuera de rango',
        resource_id: COURSE_ID,
        self_rating: rating
      })
    );
  }
  assert.equal(await countPracticeWork(), before);
  const low = await createValidWork({ title: 'Nota mínima', self_rating: 0 });
  const high = await createValidWork({ title: 'Nota máxima', self_rating: 5 });
  try {
    assert.equal((await dao.getPracticeWorkById(low))?.self_rating, 0);
    assert.equal((await dao.getPracticeWorkById(high))?.self_rating, 5);
  } finally {
    await deleteWork(low);
    await deleteWork(high);
  }
});

test('minor-pw.3 create rejects unknown kind/status values', async () => {
  await ensureFixtures();
  const before = await countPracticeWork();
  await expectValidationError(
    dao.addPracticeWork({
      title: 'Tipo inventado',
      resource_id: COURSE_ID,
      kind: 'bogus' as PracticeWork['kind']
    })
  );
  await expectValidationError(
    dao.addPracticeWork({
      title: 'Estado inventado',
      resource_id: COURSE_ID,
      status: 'ARCHIVED' as PracticeWork['status']
    })
  );
  assert.equal(await countPracticeWork(), before);
  const id = await createValidWork({ kind: 'code', status: 'IN_PROGRESS' });
  try {
    const created = await dao.getPracticeWorkById(id);
    assert.equal(created?.kind, 'code');
    assert.equal(created?.status, 'IN_PROGRESS');
  } finally {
    await deleteWork(id);
  }
});

test('minor-pw.4 create rejects blob: artifact URLs', async () => {
  await ensureFixtures();
  const before = await countPracticeWork();
  await expectValidationError(
    dao.addPracticeWork({
      title: 'Artefacto temporal',
      resource_id: COURSE_ID,
      artifact_url: 'blob:abc-123'
    })
  );
  assert.equal(await countPracticeWork(), before);
  const id = await createValidWork({ artifact_url: 'https://example.com/artefacto.pdf' });
  try {
    assert.equal(
      (await dao.getPracticeWorkById(id))?.artifact_url,
      'https://example.com/artefacto.pdf'
    );
  } finally {
    await deleteWork(id);
  }
});

test('minor-pw.5 create rejects a malformed checklist and enforces the 100-item cap', async () => {
  await ensureFixtures();
  const before = await countPracticeWork();
  await expectValidationError(
    dao.addPracticeWork({
      title: 'Lista no válida',
      resource_id: COURSE_ID,
      checklist: 'paso 1' as unknown as PracticeChecklistItem[]
    })
  );
  await expectValidationError(
    dao.addPracticeWork({
      title: 'Paso sin texto',
      resource_id: COURSE_ID,
      checklist: [{ id: 'x1', text: '   ', done: false }]
    })
  );
  const tooMany: PracticeChecklistItem[] = Array.from({ length: 101 }, (_, i) => ({
    id: `c${i}`,
    text: `Paso ${i}`,
    done: false
  }));
  await expectValidationError(
    dao.addPracticeWork({
      title: 'Lista demasiado larga',
      resource_id: COURSE_ID,
      checklist: tooMany
    })
  );
  assert.equal(await countPracticeWork(), before);
  const id = await createValidWork({
    checklist: [
      { id: 's1', text: 'Plantear', done: true },
      { id: 's2', text: 'Resolver', done: false }
    ]
  });
  try {
    assert.deepEqual((await dao.getPracticeWorkById(id))?.checklist, [
      { id: 's1', text: 'Plantear', done: true },
      { id: 's2', text: 'Resolver', done: false }
    ]);
  } finally {
    await deleteWork(id);
  }
});

test('minor-pw.6 create rejects non-text content and description', async () => {
  await ensureFixtures();
  const before = await countPracticeWork();
  await expectValidationError(
    dao.addPracticeWork({
      title: 'Contenido no válido',
      resource_id: COURSE_ID,
      content: 42 as unknown as string
    })
  );
  await expectValidationError(
    dao.addPracticeWork({
      title: 'Descripción no válida',
      resource_id: COURSE_ID,
      description: 42 as unknown as string
    })
  );
  assert.equal(await countPracticeWork(), before);
});

test('minor-pw.7 create rejects anchors that do not exist', async () => {
  await ensureFixtures();
  const before = await countPracticeWork();
  await expectValidationError(
    dao.addPracticeWork({ title: 'Recurso fantasma', resource_id: 'no-existe-recurso' })
  );
  await expectValidationError(
    dao.addPracticeWork({
      title: 'Lección fantasma',
      resource_id: COURSE_ID,
      lesson_id: 'no-existe-leccion'
    })
  );
  await expectValidationError(
    dao.addPracticeWork({
      title: 'Concepto fantasma',
      resource_id: COURSE_ID,
      concept_id: 'no-existe-concepto'
    })
  );
  assert.equal(await countPracticeWork(), before, 'Un ancla inexistente no debe escribir nada');
});

test('minor-pw.8 create accepts each anchor kind on its own', async () => {
  await ensureFixtures();
  const byLesson = await createValidWork({
    title: 'Solo lección',
    resource_id: undefined,
    lesson_id: LESSON_ID
  });
  const byConcept = await createValidWork({
    title: 'Solo concepto',
    resource_id: undefined,
    concept_id: CONCEPT_ID
  });
  try {
    assert.equal((await dao.getPracticeWorkById(byLesson))?.lesson_id, LESSON_ID);
    assert.equal((await dao.getPracticeWorkById(byConcept))?.concept_id, CONCEPT_ID);
  } finally {
    await deleteWork(byLesson);
    await deleteWork(byConcept);
  }
});

test('minor-pw.9 create without any anchor is allowed by the DAO (linkage stays a UI rule)', async () => {
  await ensureFixtures();
  const id = await dao.addPracticeWork({ title: 'Trabajo sin vínculo (DAO)' });
  try {
    const created = await dao.getPracticeWorkById(id);
    assert.ok(
      created,
      'El DAO no exige vínculo: el esquema admite huérfanos por ON DELETE SET NULL'
    );
    assert.equal(created?.resource_id, undefined);
  } finally {
    await deleteWork(id);
  }
});

test('minor-pw.10 update validates the patch and leaves the row untouched on rejection', async () => {
  await ensureFixtures();
  const id = await createValidWork({ title: 'Fila bajo prueba', self_rating: 3 });
  try {
    await expectValidationError(dao.updatePracticeWork(id, { title: '   ' }));
    await expectValidationError(dao.updatePracticeWork(id, { self_rating: 9 }));
    await expectValidationError(
      dao.updatePracticeWork(id, { status: 'DONE!' as PracticeWork['status'] })
    );
    await expectValidationError(
      dao.updatePracticeWork(id, { kind: 'nope' as PracticeWork['kind'] })
    );
    await expectValidationError(dao.updatePracticeWork(id, { artifact_url: 'blob:zzz' }));
    await expectValidationError(
      dao.updatePracticeWork(id, { checklist: [{ id: 'x', text: '', done: false }] })
    );
    await expectValidationError(
      dao.updatePracticeWork(id, { content: 7 as unknown as string })
    );
    await expectValidationError(dao.updatePracticeWork(id, { resource_id: 'recurso-fantasma' }));
    await expectValidationError(dao.updatePracticeWork(id, { lesson_id: 'leccion-fantasma' }));
    await expectValidationError(dao.updatePracticeWork(id, { concept_id: 'concepto-fantasma' }));

    const untouched = await dao.getPracticeWorkById(id);
    assert.equal(untouched?.title, 'Fila bajo prueba');
    assert.equal(untouched?.self_rating, 3);
    assert.equal(untouched?.status, 'PLANNED');
    assert.equal(untouched?.resource_id, COURSE_ID);
    assert.equal(untouched?.checklist, undefined);
  } finally {
    await deleteWork(id);
  }
});

test('minor-pw.11 update can unlink the last anchor: orphans stay editable', async () => {
  await ensureFixtures();
  const id = await createValidWork({ title: 'Huérfano futuro' });
  try {
    await dao.updatePracticeWork(id, { resource_id: undefined });
    const orphan = await dao.getPracticeWorkById(id);
    assert.ok(orphan, 'La fila sigue existiendo tras desvincularla');
    assert.equal(orphan?.resource_id, undefined);
    // Y sigue siendo editable: el borrado del padre no debe bloquear el trabajo.
    await dao.updatePracticeWork(id, {
      checklist: [{ id: 'o1', text: 'Seguir trabajando', done: false }],
      self_rating: 2
    });
    const edited = await dao.getPracticeWorkById(id);
    assert.equal(edited?.checklist?.length, 1);
    assert.equal(edited?.self_rating, 2);
  } finally {
    await deleteWork(id);
  }
});

test('minor-pw.12 update keeps its existing behaviour on the happy path', async () => {
  await ensureFixtures();
  const id = await createValidWork({ title: 'Ciclo feliz' });
  try {
    await dao.updatePracticeWork(id, { status: 'IN_PROGRESS' });
    assert.equal((await dao.getPracticeWorkById(id))?.completed_at, undefined);
    await dao.updatePracticeWork(id, { status: 'DONE' });
    assert.ok((await dao.getPracticeWorkById(id))?.completed_at, 'DONE debe sellar completed_at');
    await dao.updatePracticeWork(id, { self_rating: undefined });
    assert.equal((await dao.getPracticeWorkById(id))?.self_rating, undefined);
  } finally {
    await deleteWork(id);
  }
});

test('minor-pw.13 the panel surfaces DAO validation errors instead of swallowing them', () => {
  const source = readFileSync(
    new URL('../src/components/practice/PracticeWorkPanel.tsx', import.meta.url),
    'utf8'
  );
  assert.ok(
    source.includes('PracticeWorkValidationError'),
    'El panel debe distinguir el error de validación del DAO'
  );
  assert.ok(
    source.includes('err instanceof PracticeWorkValidationError ? err.message'),
    'El panel debe mostrar el mensaje del DAO cuando la validación rechaza el guardado'
  );
});
