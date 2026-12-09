import { useEffect, useMemo, useState } from 'react';
import { dao } from '../db/dao.ts';
import {
  buildGoalContextBooks,
  buildGoalContextCourses,
  computeGoalProgress,
  type GoalProgress
} from '../services/goals.ts';
import type { Book, Course, LearningGoal, PracticeWork } from '../types/models.ts';
import type { LanguageCode } from '../i18n/languages.ts';

/**
 * Reads the study minutes of each study-time goal, one query per goal.
 *
 * A failed query never invents a measure and never wipes the other goals:
 * that goal resolves to `null` (unknown), the rest keep their real minutes.
 * The caller (`computeGoalProgress`) renders `null` as unmeasurable, the
 * state GoalsView already shows instead of a percent.
 */
export async function fetchStudyMinutesByGoal(
  goals: readonly LearningGoal[]
): Promise<Map<string, number | null>> {
  const pairs = await Promise.all(
    goals
      .filter(goal => goal.kind === 'study_time')
      .map(async goal => {
        try {
          return [goal.id, await dao.getStudyMinutesSince(goal.created_at)] as const;
        } catch {
          return [goal.id, null] as const;
        }
      })
  );
  return new Map(pairs);
}

/**
 * Derives each goal's progress in memory.
 *
 * Only the TIME goal needs a query (minutes logged since its creation, from
 * completed sessions with `ended_at` — the canonical point-3 criterion);
 * the rest of the progress is computed purely from data the app already
 * holds. The result is memoized to avoid recomputing on every render.
 *
 * Two honesty rules:
 * - Before the first measure lands (and while a refetch is in flight) every
 *   study-time goal holds `null`, not 0: the first paint must not show a
 *   0 % the DAO never reported.
 * - `refreshSignal` re-runs the query. It is fed by the global refresh
 *   (`useAppData.refreshData`, via `App`): finishing a study session calls
 *   `onRefresh`, so the goal progress updates without waiting for a manual
 *   global refresh. The goal identity (`studyGoalKey`) alone could not do
 *   this — studying changes no goal row.
 */
export function useGoalProgress(
  goals: readonly LearningGoal[],
  courses: readonly Course[],
  books: readonly Book[],
  practiceWork: readonly PracticeWork[],
  lang: LanguageCode = 'es',
  refreshSignal?: unknown
): Map<string, GoalProgress> {
  const [studyMinutes, setStudyMinutes] = useState<Map<string, number | null>>(
    () => new Map(goals.filter(goal => goal.kind === 'study_time').map(goal => [goal.id, null] as const))
  );

  // Identity of the query-backed goals: when it changes, the effect refetches.
  const studyGoalKey = useMemo(
    () => goals.filter(goal => goal.kind === 'study_time').map(goal => `${goal.id}:${goal.created_at ?? ''}`).join('|'),
    [goals]
  );

  useEffect(() => {
    let cancelled = false;
    const studyGoals = goals.filter(goal => goal.kind === 'study_time');
    if (studyGoals.length === 0) {
      setStudyMinutes(new Map());
      return;
    }
    // Unknown until measured: no 0 % is shown while the query is in flight.
    setStudyMinutes(new Map(studyGoals.map(goal => [goal.id, null] as const)));
    fetchStudyMinutesByGoal(studyGoals).then(pairs => {
      if (!cancelled) setStudyMinutes(pairs);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studyGoalKey, refreshSignal]);

  return useMemo(() => {
    const context = {
      courses: buildGoalContextCourses(courses),
      books: buildGoalContextBooks(books),
      practice: practiceWork,
      studyMinutesByGoal: studyMinutes
    };
    const map = new Map<string, GoalProgress>();
    for (const goal of goals) {
      map.set(goal.id, computeGoalProgress(goal, context, lang));
    }
    return map;
  }, [goals, courses, books, practiceWork, studyMinutes]);
}
