
// F1 «cuenta como estudio»: formalmente cerrada Y con sello de fin
// (status = completed AND ended_at IS NOT NULL), equivalente al finalized AND ended_at
// del backend: completed ya es el marcador de cierre (solo lo pone finalizeStudySession,
// y solo con trabajo real), sin columna finalized duplicada. Una cancelada conserva
// duration_minutes como historia pero no es estudio; una completed legacy sin ended_at
// tampoco, hasta que el backfill lo reconstruya desde started_at + duration_minutes
// (nunca como «ahora»: movería sesiones viejas a «hoy»). Idempotente. Dos grafías
// porque unas consultas aliasan la tabla como s y otras no.
export const SESSION_STUDY_PREDICATE = `status = 'completed' AND ended_at IS NOT NULL`;
export const SESSION_STUDY_PREDICATE_ALIASED = `s.status = 'completed' AND s.ended_at IS NOT NULL`;

export function studySessionPredicate(alias = ''): string {
  const prefix = alias ? `${alias}.` : '';
  return `${prefix}status = 'completed' AND ${prefix}ended_at IS NOT NULL`;
}

// F2: el backfill de la nota F1. Idempotente: las filas que ya tienen ended_at no coinciden con el WHERE.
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
