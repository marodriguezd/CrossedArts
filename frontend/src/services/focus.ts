/**
 * "Today / Focus" panel: DETERMINISTIC recommendations over real data (pure
 * module). Every recommendation stems from a verifiable fact — suggestions
 * without backing data are never invented, and without actionable data the
 * list stays empty (no generic-advice filler). `reason` explains WHY each
 * item appears and is shown by the UI. Priority is an explicit per-rule
 * constant with deterministic tiebreaks (ascending id).
 */
import type {
  Book,
  Course,
  LearningGoal,
  LearningSession,
  PracticeWork,
  ResourceDestination,
  TodayStudySummary
} from '../types/models.ts';
import { resolveArtifactContextDestination } from './domainLogic.ts';
import { sessionLocalDay } from './analytics.ts';
import {
  classifyGoalDeadline,
  goalDeadlineLabel,
  normalizeGoalDate,
  type GoalProgress
} from './goals.ts';
import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';

export type FocusItemKind =
  | 'reviews'
  | 'practice'
  | 'continue_lesson'
  | 'start_course'
  | 'goal_overdue'
  | 'goal_due_soon'
  | 'goal_ready'
  | 'book';

/** Fixed priorities per rule type. Design constants, not metrics: they order actions, never rate the person. */
export const FOCUS_PRIORITY = {
  reviews: 100,
  practice: 90,
  continue_lesson: 80,
  goal_overdue: 75,
  goal_due_soon: 70,
  goal_ready: 55,
  book: 50,
  start_course: 40
} as const;

const MAX_PRACTICE_ITEMS = 3;
const MAX_GOAL_ITEMS = 3;

export interface FocusContinueTarget {
  courseId: string;
  lessonId: string | null;
  courseTitle: string;
  lessonTitle: string | null;
  moduleTitle?: string | null;
}

export interface FocusInput {
  today: TodayStudySummary;
  localDay: string;
  minutesToday?: number;
  streakDays: number;
  pendingReviews: number;
  continueTarget: FocusContinueTarget | null;
  courses: readonly Course[];
  books: readonly Book[];
  practiceWork: readonly PracticeWork[];
  goals: readonly LearningGoal[];
  goalProgress: ReadonlyMap<string, GoalProgress>;
  recentSessions: readonly LearningSession[];
}

export interface FocusItem {
  id: string;
  kind: FocusItemKind;
  title: string;
  reason: string;
  actionLabel: string;
  priority: number;
  badge?: string;
  destination?: ResourceDestination;
  tab?: string;
}

export interface FocusSummary {
  streakDays: number;
  pendingReviews: number;
  minutesToday: number;
  reviewsToday: number;
  correctToday: number;
  nextGoal: LearningGoal | null;
  nextGoalProgress: GoalProgress | null;
  nextGoalDeadline: ReturnType<typeof classifyGoalDeadline> | null;
}

export interface RecentResourceEntry {
  resourceId?: string;
  lessonId?: string;
  label: string;
  lastDay: string | null;
  minutes: number;
}

function sortPlan(items: FocusItem[]): FocusItem[] {
  return items.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
}

/** `lang` localizes all visible content; Spanish by default to preserve historic behavior (tests omit the language). */
export function buildFocusPlan(input: FocusInput, lang: LanguageCode = 'es'): FocusItem[] {
  const items: FocusItem[] = [];
  const tr = (key: string, params?: Record<string, string | number | null | undefined>): string =>
    translateKey(lang, key, params);

  if (input.pendingReviews > 0) {
    const plural = input.pendingReviews === 1 ? 'one' : 'other';
    items.push({
      id: 'focus:reviews',
      kind: 'reviews',
      title: tr(`focus.reviewTitle.${plural}`, { n: input.pendingReviews }),
      reason: tr(`focus.reviewReason.${plural}`, { n: input.pendingReviews }),
      actionLabel: tr('focus.goReview'),
      priority: FOCUS_PRIORITY.reviews,
      badge: `${input.pendingReviews}`,
      tab: 'review'
    });
  }

  const inProgress = input.practiceWork
    .filter((item) => item.status === 'IN_PROGRESS')
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || '') || a.id.localeCompare(b.id));

  inProgress.slice(0, MAX_PRACTICE_ITEMS).forEach((item, index) => {
    items.push({
      id: `focus:practice:${item.id}`,
      kind: 'practice',
      title: tr('focus.continueWork', { title: item.title }),
      reason: item.resource_id || item.lesson_id || item.concept_id
        ? tr('focus.practiceLinked')
        : tr('focus.practicePlain'),
      actionLabel: tr('focus.openWork'),
      priority: FOCUS_PRIORITY.practice - index,
      destination: resolveArtifactContextDestination({
        resourceId: item.resource_id,
        lessonId: item.lesson_id,
        conceptId: item.concept_id
      })
    });
  });

  if (input.continueTarget) {
    const target = input.continueTarget;
    items.push({
      id: 'focus:continue',
      kind: 'continue_lesson',
      title: tr('focus.continueCourse', { title: target.courseTitle }),
      reason: target.lessonTitle
        ? (target.moduleTitle
          ? tr('focus.nextLessonModule', { lesson: target.lessonTitle, module: target.moduleTitle })
          : tr('focus.nextLessonPlain', { lesson: target.lessonTitle }))
        : tr('focus.courseIncomplete'),
      actionLabel: target.lessonId ? tr('focus.continueLessonBtn') : tr('focus.viewCourse'),
      priority: FOCUS_PRIORITY.continue_lesson,
      destination: target.lessonId
        ? { tab: 'course', resourceId: target.courseId, lessonId: target.lessonId }
        : { tab: 'course', resourceId: target.courseId }
    });
  }

  const activeGoals = input.goals.filter((goal) => goal.status === 'active');
  const byDeadline = (a: LearningGoal, b: LearningGoal) => {
    const dayA = normalizeGoalDate(a.target_date) ?? '9999-12-31';
    const dayB = normalizeGoalDate(b.target_date) ?? '9999-12-31';
    return dayA.localeCompare(dayB) || a.id.localeCompare(b.id);
  };

  const overdue = activeGoals
    .filter((goal) => classifyGoalDeadline(goal, input.localDay) === 'overdue')
    .sort(byDeadline);

  overdue.slice(0, MAX_GOAL_ITEMS).forEach((goal, index) => {
    const progress = input.goalProgress.get(goal.id);
    const due = normalizeGoalDate(goal.target_date);
    items.push({
      id: `focus:goal-overdue:${goal.id}`,
      kind: 'goal_overdue',
      title: goal.title,
      reason: tr('focus.goalOverdue', {
        date: due ? tr('focus.onDate', { due }) : '',
        basis: progress?.basis ?? ''
      }).trim(),
      actionLabel: tr('focus.viewGoal'),
      priority: FOCUS_PRIORITY.goal_overdue - index,
      badge: tr('focus.overdueBadge'),
      destination: { tab: 'goals', goalId: goal.id }
    });
  });

  const dueSoon = activeGoals
    .filter((goal) => classifyGoalDeadline(goal, input.localDay) === 'due_soon')
    .sort(byDeadline);

  dueSoon.slice(0, MAX_GOAL_ITEMS).forEach((goal, index) => {
    const progress = input.goalProgress.get(goal.id);
    const due = normalizeGoalDate(goal.target_date);
    items.push({
      id: `focus:goal-duesoon:${goal.id}`,
      kind: 'goal_due_soon',
      title: goal.title,
      reason: tr('focus.goalDueSoon', { due: due ?? '-', basis: progress?.basis ?? '' }).trim(),
      actionLabel: tr('focus.viewGoal'),
      priority: FOCUS_PRIORITY.goal_due_soon - index,
      badge: goalDeadlineLabel('due_soon', lang),
      destination: { tab: 'goals', goalId: goal.id }
    });
  });

  const ready = activeGoals
    .filter((goal) => (input.goalProgress.get(goal.id)?.reachedTarget ?? false) && !overdue.includes(goal) && !dueSoon.includes(goal))
    .sort((a, b) => a.id.localeCompare(b.id));

  ready.slice(0, 2).forEach((goal, index) => {
    items.push({
      id: `focus:goal-ready:${goal.id}`,
      kind: 'goal_ready',
      title: goal.title,
      reason: tr('focus.goalReady'),
      actionLabel: tr('focus.reviewGoal'),
      priority: FOCUS_PRIORITY.goal_ready - index,
      destination: { tab: 'goals', goalId: goal.id }
    });
  });

  // 5. Started book with pages left. "Keep reading" needs evidence of reading:
  //    a book nobody opened is not a reading in progress.
  const readingBook = input.books
    .filter((book) => book.status !== 'COMPLETED')
    .filter((book) => (book.current_page ?? 0) > 0)
    .filter((book) => !book.page_count || (book.current_page ?? 0) < book.page_count)
    .sort((a, b) => a.id.localeCompare(b.id))[0];

  if (readingBook && !input.continueTarget) {
    const pages = readingBook.page_count;
    const current = readingBook.current_page ?? 0;
    items.push({
      id: `focus:book:${readingBook.id}`,
      kind: 'book',
      title: tr('focus.keepReading', { title: readingBook.title }),
      reason: pages
        ? tr('focus.pageProgress', { cur: current, pages })
        : tr('focus.bookNoPages'),
      actionLabel: tr('focus.openBook'),
      priority: FOCUS_PRIORITY.book,
      destination: { tab: 'resource', resourceId: readingBook.id }
    });
  }

  // 6. Unstarted course with recorded lessons (only when nothing better exists).
  //    "Start" is reserved for a course that has not begun: an in-progress one
  //    belongs to `continueTarget`, never to this action.
  if (!input.continueTarget) {
    const untouched = input.courses
      .filter((course) => course.status === 'NOT_STARTED')
      .filter((course) => (course.total_lessons ?? 0) > 0)
      .sort((a, b) => a.id.localeCompare(b.id))[0];

    if (untouched) {
      items.push({
        id: `focus:start:${untouched.id}`,
        kind: 'start_course',
        title: tr('focus.startCourse', { title: untouched.title }),
        reason: tr('focus.coursePending'),
        actionLabel: tr('focus.viewCourse'),
        priority: FOCUS_PRIORITY.start_course,
        destination: { tab: 'course', resourceId: untouched.id }
      });
    }
  }

  return sortPlan(items);
}

export function buildFocusSummary(input: FocusInput): FocusSummary {
  const activeGoals = input.goals
    .filter((goal) => goal.status === 'active')
    .slice()
    .sort((a, b) => {
      const dayA = normalizeGoalDate(a.target_date) ?? '9999-12-31';
      const dayB = normalizeGoalDate(b.target_date) ?? '9999-12-31';
      return dayA.localeCompare(dayB) || a.id.localeCompare(b.id);
    });

  const nextGoal = activeGoals[0] ?? null;

  return {
    streakDays: input.streakDays,
    pendingReviews: input.pendingReviews,
    minutesToday: input.minutesToday ?? 0,
    reviewsToday: input.today.items_reviewed,
    correctToday: input.today.correct_answers,
    nextGoal,
    nextGoalProgress: nextGoal ? input.goalProgress.get(nextGoal.id) ?? null : null,
    nextGoalDeadline: nextGoal ? classifyGoalDeadline(nextGoal, input.localDay) : null
  };
}

export function deriveRecentResources(
  sessions: readonly LearningSession[],
  limit: number,
  lang: LanguageCode = 'es'
): RecentResourceEntry[] {
  const map = new Map<string, RecentResourceEntry & { lastStartedAt: string }>();

  const ordered = [...sessions].sort((a, b) =>
    (b.started_at || '').localeCompare(a.started_at || '')
  );

  for (const session of ordered) {
    if (session.status !== 'completed') continue;
    const key = session.resource_id || session.lesson_id;
    if (!key) continue;
    const label = session.resource_title || session.lesson_title || translateKey(lang, 'analytics.general');
    const existing = map.get(key);
    if (existing) {
      existing.minutes += session.duration_minutes || 0;
      continue;
    }
    map.set(key, {
      resourceId: session.resource_id || undefined,
      lessonId: session.lesson_id || undefined,
      label,
      lastDay: sessionLocalDay(session.started_at || ''),
      minutes: session.duration_minutes || 0,
      lastStartedAt: session.started_at || ''
    });
  }

  return [...map.values()]
    .sort((a, b) => b.lastStartedAt.localeCompare(a.lastStartedAt))
    .slice(0, Math.max(0, limit))
    .map(({ lastStartedAt: _ignored, ...entry }) => entry);
}
