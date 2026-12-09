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

/** Study minutes per study-time goal, one query per goal. A failed query never invents a
 * measure nor wipes the others: that goal resolves to null (unknown). */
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

/** Derives each goal's progress in memory; only TIME goals query (minutes since creation,
 * from completed sessions with ended_at). Honesty rules: before the first measure lands a
 * study-time goal holds null, not 0; refreshSignal (fed by the global refresh) re-runs the
 * query, because finishing a session changes no goal row by itself. */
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
