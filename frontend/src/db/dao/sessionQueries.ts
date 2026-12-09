/**
 * SQL constants for the study session and its row mapping.
 *
 * Projection and duration calculation live here so the sessions module and
 * the rest of the DAO share exactly the same read.
 */

/**
 * Canonical "counts as study" predicate (F1).
 *
 * A session counts as study if and only if it is formally closed AND it
 * carries an end stamp: `status = 'completed' AND ended_at IS NOT NULL`.
 *
 * This is the frontend equivalent of the backend rule (`finalized AND
 * ended_at IS NOT NULL`): in the browser `status = 'completed'` already IS
 * the formal close marker — only `finalizeStudySession` sets it, and only
 * when the session did real work — so no separate `finalized` column is
 * added: it would duplicate `status` on every write. A cancelled session
 * keeps its `duration_minutes` as history, but it is not study; an active
 * session is not study yet; and a completed session without `ended_at`
 * (legacy rows predating the end stamp) is not study either, until the
 * backfill in `sqliteBridge` / `exportImport` reconstructs its `ended_at`
 * from `started_at + duration_minutes`.
 *
 * Two spellings exist because some queries alias the table as `s` and
 * others do not; both spell the same predicate. `studySessionPredicate`
 * builds either spelling from an optional alias.
 */
export const SESSION_STUDY_PREDICATE = `status = 'completed' AND ended_at IS NOT NULL`;
export const SESSION_STUDY_PREDICATE_ALIASED = `s.status = 'completed' AND s.ended_at IS NOT NULL`;

export function studySessionPredicate(alias = ''): string {
  const prefix = alias ? `${alias}.` : '';
  return `${prefix}status = 'completed' AND ${prefix}ended_at IS NOT NULL`;
}

/**
 * Backfill for legacy completed sessions without `ended_at` (F2).
 *
 * Reconstructs the end stamp as `started_at + duration_minutes`. A row
 * whose `started_at` is missing or unparseable (`datetime(started_at)` is
 * NULL) is left untouched: the predicate above excludes it, exactly as the
 * backend excludes a finalized session without an end stamp. `ended_at` is
 * never invented as "now": that would move old sessions into "today".
 * Idempotent: rows that already carry `ended_at` never match the WHERE.
 */
export const SESSION_ENDED_AT_BACKFILL_SQL = `UPDATE learning_session
  SET ended_at = datetime(started_at, '+' || COALESCE(duration_minutes, 0) || ' minutes')
  WHERE status = 'completed' AND ended_at IS NULL
    AND started_at IS NOT NULL AND datetime(started_at) IS NOT NULL`;

export const SESSION_LIVE_DURATION_SQL = `duration_minutes = CASE
  WHEN (cards_reviewed + questions_answered) > 0
  THEN MAX(1, CAST(ROUND((strftime('%s','now') - strftime('%s', started_at)) / 60.0) AS INTEGER))
  ELSE 0 END`;

export const SESSION_SELECT = `SELECT s.id, s.resource_id, s.started_at, s.ended_at, s.duration_minutes,
  s.inactive_seconds, s.mode, s.cards_reviewed, s.questions_answered, s.correct_answers, s.status,
  r.title AS resource_title, s.lesson_id, les.title AS lesson_title, s.scope
  FROM learning_session s
  LEFT JOIN learning_resource r ON s.resource_id = r.id
  LEFT JOIN lesson les ON s.lesson_id = les.id`;
