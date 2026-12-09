/**
 * Punto 12 (menores), bloque REPASO:
 * - modo mixto: `buildMixedStudyPlan` intercala tarjetas y preguntas en
 *   round-robin en vez de emitirlas en bloques;
 * - validación del rango de nota SM-2 (0–5) en los puntos de entrada de
 *   calificación del DAO (`reviewFlashcardSM2` y `reviewFlashcardInSession`,
 *   ambos a través de `applySm2Review`).
 *
 * El cálculo SM-2 en sí no se toca: el uso del ease anterior para el
 * intervalo es una decisión fijada por test.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { dbBridge } from '../src/db/sqliteBridge.ts';
import { dao } from '../src/db/dao.ts';
import { buildMixedStudyPlan } from '../src/services/domainLogic.ts';

test('12.x Mixed study plan interleaves cards and questions round-robin', () => {
  assert.deepEqual(buildMixedStudyPlan(2, 3), ['flashcard', 'practice', 'flashcard', 'practice', 'practice']);
  assert.deepEqual(buildMixedStudyPlan(3, 2), ['flashcard', 'practice', 'flashcard', 'practice', 'flashcard']);
  assert.deepEqual(buildMixedStudyPlan(1, 1), ['flashcard', 'practice']);
  assert.deepEqual(buildMixedStudyPlan(5, 5), [
    'flashcard', 'practice', 'flashcard', 'practice', 'flashcard',
    'practice', 'flashcard', 'practice', 'flashcard', 'practice'
  ]);
});

test('12.x Mixed study plan keeps totals and single-kind plans unchanged', () => {
  assert.deepEqual(buildMixedStudyPlan(0, 2), ['practice', 'practice']);
  assert.deepEqual(buildMixedStudyPlan(2, 0), ['flashcard', 'flashcard']);
  assert.deepEqual(buildMixedStudyPlan(0, 0), []);
  assert.deepEqual(buildMixedStudyPlan(-3, 1), ['practice']);
  assert.deepEqual(buildMixedStudyPlan(1, -2), ['flashcard']);

  const plan = buildMixedStudyPlan(4, 7);
  assert.equal(plan.length, 11);
  assert.equal(plan.filter(k => k === 'flashcard').length, 4);
  assert.equal(plan.filter(k => k === 'practice').length, 7);
});

test('12.x Mixed study plan is deterministic', () => {
  assert.deepEqual(buildMixedStudyPlan(2, 3), buildMixedStudyPlan(2, 3));
  assert.deepEqual(buildMixedStudyPlan(7, 4), buildMixedStudyPlan(7, 4));
});

async function seedReviewCard(id: string): Promise<void> {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  db.run(
    `INSERT INTO flashcard (id, resource_id, front, back, repetition_count, interval_days, ease_factor, due_date)
     VALUES ('${id}', 'c1-react', 'Pregunta rango', 'Respuesta rango', 2, 6, 2.5, datetime('now'))`
  );
}

async function readCard(id: string) {
  const cards = await dao.getFlashcards();
  return cards.find(c => c.id === id);
}

test('12.x reviewFlashcardSM2 rejects grades outside 0–5 without persisting', async () => {
  const cardId = 'test-grade-range-sm2';
  await seedReviewCard(cardId);
  const before = await readCard(cardId);

  for (const badGrade of [-1, 6, 100, 2.5, NaN]) {
    await assert.rejects(
      dao.reviewFlashcardSM2(cardId, badGrade),
      (err: unknown) => err instanceof RangeError && /0 to 5/.test((err as Error).message),
      `grade ${badGrade} must be rejected with a RangeError`
    );
  }

  const after = await readCard(cardId);
  assert.deepEqual(
    { repetition_count: after?.repetition_count, interval_days: after?.interval_days, ease_factor: after?.ease_factor },
    { repetition_count: before?.repetition_count, interval_days: before?.interval_days, ease_factor: before?.ease_factor },
    'a rejected grade must not change the card'
  );
});

test('12.x reviewFlashcardSM2 accepts the boundary grades 0 and 5', async () => {
  const cardId = 'test-grade-range-bounds';
  await seedReviewCard(cardId);

  const zero = await dao.reviewFlashcardSM2(cardId, 0);
  assert.ok(zero, 'grade 0 is valid');
  assert.equal(zero.repetitionCount, 0, 'grade 0 resets repetitions');

  const five = await dao.reviewFlashcardSM2(cardId, 5);
  assert.ok(five, 'grade 5 is valid');
  assert.equal(five.repetitionCount, 1);
});

test('12.x reviewFlashcardInSession rejects grades outside 0–5 without persisting or counting', async () => {
  const cardId = 'test-grade-range-session';
  await seedReviewCard(cardId);
  const before = await readCard(cardId);

  await assert.rejects(
    dao.reviewFlashcardInSession(cardId, 7, null),
    (err: unknown) => err instanceof RangeError && /0 to 5/.test((err as Error).message)
  );
  await assert.rejects(
    dao.reviewFlashcardInSession(cardId, -1, null),
    (err: unknown) => err instanceof RangeError
  );

  const after = await readCard(cardId);
  assert.deepEqual(
    { repetition_count: after?.repetition_count, interval_days: after?.interval_days, ease_factor: after?.ease_factor },
    { repetition_count: before?.repetition_count, interval_days: before?.interval_days, ease_factor: before?.ease_factor },
    'a rejected grade must not change the card even through the session path'
  );
});
