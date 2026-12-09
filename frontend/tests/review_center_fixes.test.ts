import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { dbBridge } from '../src/db/sqliteBridge.ts';
import { dao } from '../src/db/dao.ts';

const reviewCenterSource = readFileSync(new URL('../src/pages/ReviewCenter.tsx', import.meta.url), 'utf8');
const ratingBarSource = readFileSync(new URL('../src/components/review/RatingBar.tsx', import.meta.url), 'utf8');

test('6.1 getDueFlashcards filters the due queue by lesson', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  const course = await dao.getCourseById('c1-react');
  assert.ok(course?.modules?.[0]?.lessons && course.modules[0].lessons.length >= 2, 'demo course has at least two lessons');
  const firstLessonId = course.modules[0].lessons[0].id;
  const secondLessonId = course.modules[0].lessons[1].id;

  const first = await dao.createFlashcard({ resource_id: 'c1-react', lesson_id: firstLessonId, front: 'First lesson card', back: 'Back one' });
  const second = await dao.createFlashcard({ resource_id: 'c1-react', lesson_id: secondLessonId, front: 'Second lesson card', back: 'Back two' });
  assert.ok(first.success && first.id, 'first lesson card is created');
  assert.ok(second.success && second.id, 'second lesson card is created');

  // Due yesterday: the review queue must not depend on the clock crossing a second.
  db.run("UPDATE flashcard SET due_date = datetime('now', '-1 day') WHERE id IN (?, ?)", [first.id, second.id]);

  try {
    const lessonQueue = await dao.getDueFlashcards('c1-react', firstLessonId);
    const lessonIds = lessonQueue.map(c => c.id);
    assert.ok(lessonIds.includes(first.id), 'lesson queue holds the card of that lesson');
    assert.ok(!lessonIds.includes(second.id), 'lesson queue excludes the card of the other lesson');

    const resourceQueue = await dao.getDueFlashcards('c1-react');
    const resourceIds = resourceQueue.map(c => c.id);
    assert.ok(resourceIds.includes(first.id) && resourceIds.includes(second.id), 'resource queue without a lesson still holds both cards');

    const lessonOnlyQueue = await dao.getDueFlashcards(undefined, secondLessonId);
    const lessonOnlyIds = lessonOnlyQueue.map(c => c.id);
    assert.ok(lessonOnlyIds.includes(second.id), 'lesson-only filter holds the card of that lesson');
    assert.ok(!lessonOnlyIds.includes(first.id), 'lesson-only filter excludes the card of the other lesson');
  } finally {
    await dao.deleteFlashcard(first.id!);
    await dao.deleteFlashcard(second.id!);
  }
});

test('6.2 prepareItems reads the current origin filter and passes the lesson scope to the DAO', () => {
  assert.ok(
    reviewCenterSource.includes('dao.getDueFlashcards(resourceId, lessonId)'),
    'prepareItems passes the lesson id to getDueFlashcards'
  );
  assert.ok(
    reviewCenterSource.includes('[count, difficulty, topic, t, originFilter, resourceKindMap]'),
    'prepareItems lists originFilter and resourceKindMap in its dependencies'
  );
  assert.ok(
    reviewCenterSource.includes('prepareItems(state.mode, state.resourceId, selectedResource?.title, state.lessonId)'),
    'retrying the preparation keeps the lesson scope instead of dropping it'
  );
  assert.ok(
    reviewCenterSource.includes("(!selectedLessonId || f.lesson_id === selectedLessonId)"),
    'the due counter filters by the selected lesson, so it agrees with the prepared queue'
  );
});

test('6.3 grading and answer submission are guarded while a write is in flight', () => {
  // handleGrade: a second grade while the SM-2 write awaits must be a no-op.
  assert.ok(
    reviewCenterSource.includes('if (!currentCard || !state.sessionId || gradingRef.current) return;'),
    'handleGrade returns early while a grade is in flight'
  );
  assert.ok(
    reviewCenterSource.includes('gradingRef.current = true;'),
    'handleGrade marks the grade as in flight before awaiting'
  );
  assert.ok(
    reviewCenterSource.includes('gradingRef.current = false;'),
    'handleGrade clears the in-flight mark so a failed grade can be retried'
  );
  assert.ok(
    reviewCenterSource.includes('disabled={isGrading}'),
    'ReviewCenter disables the grade buttons while grading'
  );
  assert.ok(
    ratingBarSource.includes('disabled?: boolean;'),
    'RatingBar accepts a disabled flag'
  );
  assert.ok(
    ratingBarSource.includes('disabled={disabled}'),
    'RatingBar applies the disabled flag to the grade buttons'
  );

  // handleSubmitAnswer: a second submit while the answer write awaits must be a no-op.
  assert.ok(
    reviewCenterSource.includes('if (selectedOption === null || !currentQuestion || submittingRef.current) return;'),
    'handleSubmitAnswer returns early while a submit is in flight'
  );
  assert.ok(
    reviewCenterSource.includes('submittingRef.current = true;'),
    'handleSubmitAnswer marks the submit as in flight before awaiting'
  );
  assert.ok(
    reviewCenterSource.includes('submittingRef.current = false;'),
    'handleSubmitAnswer clears the in-flight mark'
  );
});
