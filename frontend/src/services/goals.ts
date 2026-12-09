/**
 * Learning goals: validation, derived progress, date states (pure logic).
 * Governing principles: progress is NEVER persisted — it derives from real
 * data on every read. Each kind measures ONE thing only; kinds never blend
 * into one percent. Without an honest measure, `measurable` is `false` and
 * percent is `null` (never an invented 0%): a `null` study-time entry means
 * UNKNOWN (DAO could not report), while an explicit `0` is a real zero.
 */
import type { Book, Course, LearningGoal, GoalKind, PracticeWork } from '../types/models.ts';
import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';

export const GOAL_KIND_LABELS: Record<GoalKind, string> = {
  course: translateKey('es', 'goals.kind.course'),
  book: translateKey('es', 'goals.kind.book'),
  practice: translateKey('es', 'goals.kind.practice'),
  study_time: translateKey('es', 'goals.kind.study_time'),
  custom: translateKey('es', 'goals.kind.custom')
};

export const GOAL_KINDS: GoalKind[] = ['course', 'book', 'practice', 'study_time', 'custom'];

export function goalKindLabel(kind: GoalKind, lang: LanguageCode = 'es'): string {
  return translateKey(lang, `goals.kind.${kind}`);
}

export type GoalUnit = 'lessons' | 'pages' | 'pieces' | 'minutes' | 'none';

export function goalUnitLabel(unit: GoalUnit, lang: LanguageCode = 'es'): string {
  return translateKey(lang, `goals.unit.${unit}`);
}

export const GOAL_KINDS_REQUIRING_RESOURCE: ReadonlySet<GoalKind> = new Set<GoalKind>(['course', 'book']);

const GOAL_UNIT_BY_KIND: Record<GoalKind, GoalUnit> = {
  course: 'lessons',
  book: 'pages',
  practice: 'pieces',
  study_time: 'minutes',
  custom: 'none'
};

export interface GoalDraft {
  title: string;
  description?: string | null;
  kind: GoalKind;
  resource_id?: string | null;
  target_value?: number | null;
  target_date?: string | null;
}

export interface GoalValidation {
  ok: boolean;
  error?: string;
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export function normalizeGoalDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!DAY_PATTERN.test(trimmed)) return null;
  const day = trimmed.slice(0, 10);
  const parsed = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  if (parsed.toISOString().slice(0, 10) !== day) return null;
  return day;
}

/** Validation rules: title required; course/book require a linked resource (nothing measurable without it); a numeric target must be finite and > 0; study time requires a minute target; target dates must be real dates; `blob:` URLs are never accepted. */
export function validateGoalDraft(draft: GoalDraft, lang: LanguageCode = 'es'): GoalValidation {
  if (!draft.title || !draft.title.trim()) {
    return { ok: false, error: translateKey(lang, 'goals.validate.title') };
  }

  if (GOAL_KINDS_REQUIRING_RESOURCE.has(draft.kind) && !draft.resource_id) {
    return { ok: false, error: translateKey(lang, 'goals.validate.resource') };
  }

  if (draft.target_value !== undefined && draft.target_value !== null) {
    const value = draft.target_value;
    if (!Number.isFinite(value) || value <= 0) {
      return { ok: false, error: translateKey(lang, 'goals.validate.targetNumber') };
    }
  }

  if (draft.kind === 'study_time' && !(typeof draft.target_value === 'number' && draft.target_value > 0)) {
    return { ok: false, error: translateKey(lang, 'goals.validate.studyMinutes') };
  }

  if (draft.target_date !== undefined && draft.target_date !== null && draft.target_date !== '') {
    if (!normalizeGoalDate(draft.target_date)) {
      return { ok: false, error: translateKey(lang, 'goals.validate.badDate') };
    }
  }

  // A `blob:` URL is a temporary handle to a local file (AGENTS.md §5), so it
  // must never reach SQLite through a description.
  if (draft.description && /\bblob:\S+/i.test(draft.description)) {
    return { ok: false, error: translateKey(lang, 'goals.validate.descriptionBlob') };
  }

  return { ok: true };
}

export interface GoalCourseContext {
  title: string;
  total_lessons: number;
  completed_lessons: number;
}

export interface GoalBookContext {
  title: string;
  page_count?: number | null;
  current_page?: number | null;
  reading_percentage?: number | null;
}

export interface GoalProgressContext {
  courses: ReadonlyMap<string, GoalCourseContext>;
  books: ReadonlyMap<string, GoalBookContext>;
  practice: readonly PracticeWork[];
  /**
   * Study minutes logged since each goal's creation, keyed by goal id.
   * Injected from the DAO to keep this module SQLite-free.
   *
   * A value of `null` means the measure is UNKNOWN (the DAO query failed or
   * has not reported yet): the goal is unmeasurable, never 0%. An explicit
   * `0` is a real measured zero. A goal with no entry at all keeps the
   * historic behaviour (0) for callers that build a context without ever
   * querying the DAO; the hook always writes an entry per study-time goal.
   */
  studyMinutesByGoal: ReadonlyMap<string, number | null>;
}

export interface GoalProgress {
  measurable: boolean;
  current: number | null;
  target: number | null;
  percent: number | null;
  unit: GoalUnit;
  basis: string;
  missingResource: boolean;
  reachedTarget: boolean;
}

function unmeasurable(unit: GoalUnit, basis: string, missingResource = false): GoalProgress {
  return {
    measurable: false,
    current: null,
    target: null,
    percent: null,
    unit,
    basis,
    missingResource,
    reachedTarget: false
  };
}

function measured(
  unit: GoalUnit,
  basis: string,
  current: number,
  target: number | null,
  missingResource = false
): GoalProgress {
  const percent = target !== null && target > 0
    ? Math.max(0, Math.min(100, Math.round((current / target) * 100)))
    : null;
  return {
    measurable: true,
    current,
    target,
    percent,
    unit,
    basis,
    missingResource,
    reachedTarget: target !== null && target > 0 && current >= target
  };
}

/** Documented edge cases (all tested): lessons-less course, page-less book, practice without target -> unmeasurable; deleted linked resource -> `missingResource`; custom goals -> never measurable, completed manually. */
export function computeGoalProgress(
  goal: LearningGoal,
  context: GoalProgressContext,
  lang: LanguageCode = 'es'
): GoalProgress {
  const unit = GOAL_UNIT_BY_KIND[goal.kind] ?? 'none';
  const tr = (key: string, params?: Record<string, string | number | null | undefined>): string =>
    translateKey(lang, key, params);

  switch (goal.kind) {
    case 'course': {
      if (!goal.resource_id) return unmeasurable(unit, tr('goals.basis.noResource'));
      const course = context.courses.get(goal.resource_id);
      if (!course) return unmeasurable(unit, tr('goals.basis.courseGone'), true);
      if (!course.total_lessons || course.total_lessons <= 0) {
        return unmeasurable(unit, tr('goals.basis.courseNoLessons'));
      }
      return measured(
        unit,
        tr('goals.basis.courseLessons', { title: course.title }),
        course.completed_lessons,
        course.total_lessons
      );
    }

    case 'book': {
      if (!goal.resource_id) return unmeasurable(unit, tr('goals.basis.noResource'));
      const book = context.books.get(goal.resource_id);
      if (!book) return unmeasurable(unit, tr('goals.basis.bookGone'), true);
      const pageCount = book.page_count ?? null;
      if (!pageCount || pageCount <= 0) return unmeasurable(unit, tr('goals.basis.bookNoPages'));
      const current = Math.max(0, book.current_page ?? 0);
      return measured(unit, tr('goals.basis.bookPages', { title: book.title }), current, pageCount);
    }

    case 'practice': {
      const scope = goal.resource_id
        ? context.practice.filter((item) => item.resource_id === goal.resource_id)
        : [...context.practice];
      const done = scope.filter((item) => item.status === 'DONE').length;
      const explicitTarget = typeof goal.target_value === 'number' && goal.target_value > 0
        ? goal.target_value
        : null;
      const target = explicitTarget ?? scope.length;

      if (target <= 0) {
        return unmeasurable(
          unit,
          goal.resource_id
            ? tr('goals.basis.practiceNoneScoped')
            : tr('goals.basis.practiceNone')
        );
      }
      return measured(
        unit,
        explicitTarget
          ? tr('goals.basis.practiceTarget')
          : tr('goals.basis.practiceAll'),
        done,
        target
      );
    }

    case 'study_time': {
      const target = typeof goal.target_value === 'number' && goal.target_value > 0 ? goal.target_value : null;
      if (target === null) return unmeasurable(unit, tr('goals.basis.studyNoTarget'));
      // Unknown measure (DAO failure / not yet reported): reuse the
      // unmeasurable state GoalsView already renders ("no medible") instead
      // of inventing a 0 %. Only completed sessions with `ended_at` feed the
      // DAO query (canonical point-3 criterion), so a measured value here is
      // already honest; this branch only covers the query itself failing.
      const minutes = context.studyMinutesByGoal.get(goal.id);
      if (minutes === null) return unmeasurable(unit, tr('goals.basis.studyMinutes'));
      const current = Math.max(0, minutes ?? 0);
      return measured(unit, tr('goals.basis.studyMinutes'), current, target);
    }

    case 'custom':
    default:
      return unmeasurable('none', tr('goals.basis.customManual'));
  }
}

export type GoalDeadlineState = 'completed' | 'overdue' | 'due_soon' | 'upcoming' | 'no_deadline';

export const GOAL_DUE_SOON_DAYS = 7;

export function goalDeadlineLabel(
  state: GoalDeadlineState,
  lang: LanguageCode = 'es',
): string {
  return translateKey(lang, `goals.deadline.${state}`);
}

export function classifyGoalDeadline(
  goal: Pick<LearningGoal, 'status' | 'target_date'>,
  today: string
): GoalDeadlineState {
  if (goal.status === 'completed') return 'completed';
  const due = normalizeGoalDate(goal.target_date);
  if (!due) return 'no_deadline';

  const diff = diffDays(today, due);
  if (Number.isNaN(diff)) return 'no_deadline';
  if (diff < 0) return 'overdue';
  if (diff <= GOAL_DUE_SOON_DAYS) return 'due_soon';
  return 'upcoming';
}

export function diffDays(from: string, to: string): number {
  const a = Date.parse(`${from.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${to.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.NaN;
  return Math.round((b - a) / 86_400_000);
}

export interface GoalSummary {
  total: number;
  active: number;
  completed: number;
  overdue: number;
  dueSoon: number;
  readyToComplete: number;
}

export function summarizeGoals(
  goals: readonly LearningGoal[],
  progressOf: (goal: LearningGoal) => GoalProgress,
  today: string
): GoalSummary {
  const summary: GoalSummary = {
    total: goals.length,
    active: 0,
    completed: 0,
    overdue: 0,
    dueSoon: 0,
    readyToComplete: 0
  };

  for (const goal of goals) {
    if (goal.status === 'completed') {
      summary.completed += 1;
      continue;
    }
    summary.active += 1;
    const deadline = classifyGoalDeadline(goal, today);
    if (deadline === 'overdue') summary.overdue += 1;
    if (deadline === 'due_soon') summary.dueSoon += 1;
    const progress = progressOf(goal);
    if (progress.reachedTarget) summary.readyToComplete += 1;
  }

  return summary;
}

export function buildGoalContextCourses(courses: readonly Course[]): Map<string, GoalCourseContext> {
  const map = new Map<string, GoalCourseContext>();
  for (const course of courses) {
    map.set(course.id, {
      title: course.title,
      total_lessons: course.total_lessons ?? 0,
      completed_lessons: course.completed_lessons ?? 0
    });
  }
  return map;
}

export function buildGoalContextBooks(books: readonly Book[]): Map<string, GoalBookContext> {
  const map = new Map<string, GoalBookContext>();
  for (const book of books) {
    map.set(book.id, {
      title: book.title,
      page_count: book.page_count ?? null,
      current_page: book.current_page ?? null,
      reading_percentage: book.reading_percentage ?? null
    });
  }
  return map;
}
