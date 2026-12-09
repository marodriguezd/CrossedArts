/**
 * Study sessions: KPIs, daily activity, lifecycle, analytics.
 *
 * Domain scope (single rule in `services/sessionScope.ts`): a session is LESSON,
 * RESOURCE, or GLOBAL (anchorless cross-cutting review). Scope persists
 * explicitly and derives from anchors on write.
 *
 * This module knows nothing else of the domain: it uses the platform
 * adapter (`platformAdapter.getDatabase()` / `persist()`) and its own
 * projection constants. Sibling-method calls (`this.*`) resolve through the
 * composed `dao` object.
 */
import { platformAdapter, type DatabaseHandle } from '../../platform/index.ts';
import {
  SESSION_SELECT,
  SESSION_LIVE_DURATION_SQL,
  SESSION_STUDY_PREDICATE,
  SESSION_STUDY_PREDICATE_ALIASED
} from './sessionQueries.ts';
import { mapLearningSessionRow } from './sqlRows.ts';
import { resolveLocalDay, computeActiveStreak } from '../../services/localDate.ts';
import { generateDailyActivitySeries } from '../../services/domainLogic.ts';
import type { LanguageCode } from '../../i18n/languages.ts';

/**
 * Session card counter without persisting.
 *
 * Shared by `recordStudyFlashcardReview` and the compound review operation:
 * grading a card updates the card, the SM-2 schedule and the session counter in
 * one shot, so the snapshot is written ONCE instead of twice.
 */
export function applyStudyFlashcardReviewIncrement(
  db: DatabaseHandle,
  sessionId: string
): boolean {
  db.run(
    `UPDATE learning_session
     SET cards_reviewed = cards_reviewed + 1, ${SESSION_LIVE_DURATION_SQL}
     WHERE id = ? AND status = 'active'`,
    [sessionId]
  );
  // A finished session matches no row: the caller reports it without treating
  // it as a failure.
  return db.getRowsModified() > 0;
}

import type {
  DailyActivityPoint,
  KPIMetrics,
  LearningSession,
  StudySessionMode,
  StudySessionStatus,
  TimeRangeFilter,
  TodayStudySummary
} from '../../types/models.ts';
import {
  resolveStudySessionScope,
  validateStudySessionScope,
  type StudySessionScope
} from '../../services/sessionScope.ts';
import { translateKey } from '../../i18n/dictionaries.ts';
import { daoLang } from '../daoLanguage.ts';

export const sessionDao = {
  async startStudySession(params: {
    mode: StudySessionMode;
    resourceId?: string;
    lessonId?: string;
    scope?: StudySessionScope;
  }): Promise<string> {
    const db = platformAdapter.getDatabase();
    const anchors = { resourceId: params.resourceId, lessonId: params.lessonId };
    const scope = params.scope ?? resolveStudySessionScope(anchors);
    const consistency = validateStudySessionScope(scope, anchors, daoLang());
    if (!consistency.ok) {
      throw new Error(consistency.error || translateKey(daoLang(), 'dao.err.sessionScope'));
    }

    const id = `ss_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    db.run(
      `INSERT INTO learning_session
        (id, resource_id, lesson_id, scope, started_at, mode, status, duration_minutes, inactive_seconds, cards_reviewed, questions_answered, correct_answers)
       VALUES (?, ?, ?, ?, datetime('now'), ?, 'active', 0, 0, 0, 0, 0)`,
      [id, params.resourceId || null, params.lessonId || null, scope, params.mode]
    );
    // A persist failure propagates and rolls back: the UI must never start a
    // ghost session that later shows as active.
    try {
      await platformAdapter.persist();
    } catch (err) {
      db.run('DELETE FROM learning_session WHERE id = ?', [id]);
      throw err;
    }
    return id;
  },
  async getKPIs(): Promise<KPIMetrics> {
    const db = platformAdapter.getDatabase();
    const resTotal = db.exec("SELECT COUNT(*) FROM learning_resource")[0]?.values[0][0] as number || 0;
    const resCompleted = db.exec("SELECT COUNT(*) FROM learning_resource WHERE status = 'COMPLETED'")[0]?.values[0][0] as number || 0;
    const studyMins = db.exec(`SELECT SUM(duration_minutes) FROM learning_session WHERE ${SESSION_STUDY_PREDICATE}`)[0]?.values[0][0] as number || 0;
    const pendingReviews = db.exec("SELECT COUNT(*) FROM flashcard WHERE datetime(due_date) <= datetime('now')")[0]?.values[0][0] as number || 0;

    const streakDays = await this.getActiveStreak();
    const today = await this.getTodayStudySummary();

    return {
      total_resources: resTotal,
      completed_resources: resCompleted,
      total_study_hours: Number((studyMins / 60).toFixed(1)),
      active_streak_days: streakDays,
      pending_reviews: pendingReviews,
      today
    };
  },
  async getTodayStudySummary(): Promise<TodayStudySummary> {
    const db = platformAdapter.getDatabase();
    // "Today" is the user's LOCAL calendar day, resolved in JavaScript and
    // passed as a parameter. It used to be `date('now')` (UTC), which shifted
    // the study day away from the user's clock.
    const { day, utcOffsetModifier } = resolveLocalDay();
    const res = db.exec(`
      SELECT COALESCE(SUM(cards_reviewed), 0), COALESCE(SUM(questions_answered), 0), COALESCE(SUM(correct_answers), 0)
      FROM learning_session
      WHERE date(started_at, ?) = ? AND ${SESSION_STUDY_PREDICATE}
    `, [utcOffsetModifier, day]);
    const row = res.length ? res[0].values[0] : [0, 0, 0];
    const flashcards = Number(row[0]) || 0;
    const questions = Number(row[1]) || 0;
    return {
      items_reviewed: flashcards + questions,
      flashcards_reviewed: flashcards,
      questions_answered: questions,
      correct_answers: Number(row[2]) || 0
    };
  },
  async getDailyActivitySeries(range: TimeRangeFilter = '7d', lang: LanguageCode = 'es'): Promise<DailyActivityPoint[]> {
    const db = platformAdapter.getDatabase();
    const { day: todayStr, utcOffsetModifier } = resolveLocalDay();

    const res = db.exec(`
      SELECT date(started_at, ?) AS study_day,
             COALESCE(SUM(duration_minutes), 0) AS total_minutes,
             COALESCE(SUM(cards_reviewed + questions_answered), 0) AS total_reviews
      FROM learning_session
      WHERE ${SESSION_STUDY_PREDICATE}
        AND ((cards_reviewed + questions_answered) > 0 OR duration_minutes > 0)
      GROUP BY study_day
      ORDER BY study_day ASC
    `, [utcOffsetModifier]);

    const history: Array<{ date: string; minutes: number; reviews: number }> = [];
    if (res.length && res[0].values.length) {
      for (const row of res[0].values) {
        history.push({
          date: String(row[0]),
          minutes: Number(row[1]) || 0,
          reviews: Number(row[2]) || 0
        });
      }
    }

    return generateDailyActivitySeries(history, range, todayStr, lang);
  },
  async getRecentStudySessions(limit: number = 5): Promise<LearningSession[]> {
    const db = platformAdapter.getDatabase();
    // A completed session is learning history in all THREE canonical scopes:
    // lesson, resource, and global (cross-cutting review). The `status` filter
    // stays (a cancelled or activity-less session is not history), and the
    // global scope is no longer dropped: it is a legitimate, explicit session,
    // not a "scopeless" one. No resource_id is invented: `resource_title` and
    // `lesson_title` still resolve via LEFT JOIN. The shared study predicate
    // additionally requires `ended_at`: a completed session without an end
    // stamp is legacy data, not history (see `sessionQueries.ts`).
    const res = db.exec(`${SESSION_SELECT}
      WHERE ${SESSION_STUDY_PREDICATE_ALIASED}
      ORDER BY datetime(s.started_at) DESC, s.id DESC
      LIMIT ?`, [Math.max(1, Math.floor(limit))]);
    if (!res.length) return [];
    return res[0].values.map(mapLearningSessionRow);
  },
  async getActiveStudySession(): Promise<LearningSession | null> {
    const db = platformAdapter.getDatabase();
    const res = db.exec(`${SESSION_SELECT}
      WHERE s.status = 'active'
      ORDER BY datetime(s.started_at) DESC, s.id DESC
      LIMIT 1`);
    if (!res.length || !res[0].values.length) return null;
    return mapLearningSessionRow(res[0].values[0]);
  },
  async getStudySessionById(id: string): Promise<LearningSession | null> {
    const db = platformAdapter.getDatabase();
    const res = db.exec(`${SESSION_SELECT} WHERE s.id = ?`, [id]);
    if (!res.length || !res[0].values.length) return null;
    return mapLearningSessionRow(res[0].values[0]);
  },
  async recordStudyFlashcardReview(sessionId: string): Promise<void> {
    const db = platformAdapter.getDatabase();
    applyStudyFlashcardReviewIncrement(db, sessionId);
    await platformAdapter.persist();
  },
  async recordStudyQuestionAnswer(sessionId: string, correct: boolean): Promise<void> {
    const db = platformAdapter.getDatabase();
    db.run(
      `UPDATE learning_session
       SET questions_answered = questions_answered + 1,
           correct_answers = correct_answers + ?,
           ${SESSION_LIVE_DURATION_SQL}
       WHERE id = ? AND status = 'active'`,
      [correct ? 1 : 0, sessionId]
    );
    await platformAdapter.persist();
  },
  async finalizeStudySession(sessionId: string): Promise<StudySessionStatus> {
    const db = platformAdapter.getDatabase();
    const active = db.exec("SELECT duration_minutes FROM learning_session WHERE id = ? AND status = 'active'", [sessionId]);
    if (!active.length || !active[0].values.length) {
      const current = db.exec('SELECT status FROM learning_session WHERE id = ?', [sessionId]);
      return (current.length && current[0].values.length ? (current[0].values[0][0] as StudySessionStatus) : 'cancelled');
    }
    const prevDuration = Number(active[0].values[0][0]) || 0;
    db.run(
      `UPDATE learning_session
       SET ended_at = datetime('now'),
           status = CASE WHEN (cards_reviewed + questions_answered) > 0 THEN 'completed' ELSE 'cancelled' END,
           duration_minutes = CASE
             WHEN (cards_reviewed + questions_answered) > 0
             THEN MAX(1, CAST(ROUND((strftime('%s','now') - strftime('%s', started_at)) / 60.0) AS INTEGER))
             ELSE 0 END
       WHERE id = ? AND status = 'active'`,
      [sessionId]
    );
    try {
      await platformAdapter.persist();
    } catch (err) {
      // Roll back the in-memory change: the session stays active and the UI
      // reports no unpersisted finalization.
      db.run("UPDATE learning_session SET status = 'active', ended_at = NULL, duration_minutes = ? WHERE id = ?", [prevDuration, sessionId]);
      throw err;
    }
    const res = db.exec('SELECT status FROM learning_session WHERE id = ?', [sessionId]);
    return (res.length && res[0].values.length ? (res[0].values[0][0] as StudySessionStatus) : 'cancelled');
  },
  async cancelStudySession(sessionId: string): Promise<void> {
    const db = platformAdapter.getDatabase();
    const active = db.exec("SELECT duration_minutes FROM learning_session WHERE id = ? AND status = 'active'", [sessionId]);
    if (!active.length || !active[0].values.length) return;
    const prevDuration = Number(active[0].values[0][0]) || 0;
    db.run(
      `UPDATE learning_session
       SET ended_at = datetime('now'),
           status = 'cancelled',
           duration_minutes = CASE
             WHEN (cards_reviewed + questions_answered) > 0
             THEN MAX(1, CAST(ROUND((strftime('%s','now') - strftime('%s', started_at)) / 60.0) AS INTEGER))
             ELSE 0 END
       WHERE id = ? AND status = 'active'`,
      [sessionId]
    );
    try {
      await platformAdapter.persist();
    } catch (err) {
      db.run("UPDATE learning_session SET status = 'active', ended_at = NULL, duration_minutes = ? WHERE id = ?", [prevDuration, sessionId]);
      throw err;
    }
  },
  async getActiveStreak(): Promise<number> {
    const db = platformAdapter.getDatabase();
    const { day: todayStr, utcOffsetModifier } = resolveLocalDay();
    const res = db.exec(`
      SELECT DISTINCT date(started_at, ?) AS study_day
      FROM learning_session
      WHERE ${SESSION_STUDY_PREDICATE} AND duration_minutes > 0
      ORDER BY study_day DESC
    `, [utcOffsetModifier]);

    if (!res.length || !res[0].values.length) return 0;

    const dates = new Set(res[0].values.map(row => String(row[0])));
    return computeActiveStreak(dates, todayStr);
  },
  async getStudyMinutesSince(sinceIso?: string): Promise<number> {
    const db = platformAdapter.getDatabase();
    const res = sinceIso
      ? db.exec(
          `SELECT COALESCE(SUM(duration_minutes), 0) FROM learning_session WHERE ${SESSION_STUDY_PREDICATE} AND datetime(started_at) >= datetime(?)`,
          [sinceIso]
        )
      : db.exec(`SELECT COALESCE(SUM(duration_minutes), 0) FROM learning_session WHERE ${SESSION_STUDY_PREDICATE}`);
    return res.length ? Number(res[0].values[0][0]) || 0 : 0;
  },
  async getSessionsForAnalytics(): Promise<LearningSession[]> {
    const db = platformAdapter.getDatabase();
    const res = db.exec(
      `${SESSION_SELECT}
       WHERE ${SESSION_STUDY_PREDICATE_ALIASED}
       ORDER BY datetime(s.started_at) ASC, s.id ASC`
    );
    if (!res.length) return [];
    return res[0].values.map(mapLearningSessionRow);
  },
};
