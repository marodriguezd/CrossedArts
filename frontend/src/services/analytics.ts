/**
 * Learning analytics: PURE aggregations over data already recorded.
 * Honesty rules: only real facts are measured (minutes, days, sessions,
 * cards, hits, progress) — NO psychological/motivation/productivity scores.
 * A ratio with no denominator is `null` and the UI says so. Study days are
 * LOCAL calendar days (services/localDate.ts), injectable for deterministic
 * tests.
 */
import type { Book, Course, LearningSession, PracticeWork, TimeRangeFilter, DailyActivityPoint } from '../types/models.ts';
import { resolveLocalDay, shiftIsoDay } from './localDate.ts';
import type { LanguageCode } from '../i18n/languages.ts';
import { translateKey } from '../i18n/dictionaries.ts';
import { summarizePracticeWork, type PracticeWorkSummary } from './practiceWork.ts';

export type AnalyticsRange = TimeRangeFilter;

export const ANALYTICS_RANGES: AnalyticsRange[] = ['7d', '30d', '90d', 'all'];

export function analyticsRangeLabel(range: AnalyticsRange, lang: LanguageCode = 'es'): string {
  return translateKey(lang, `analytics.range.${range}`);
}

export function rangeDayCount(range: AnalyticsRange): number | null {
  if (range === '7d') return 7;
  if (range === '30d') return 30;
  if (range === '90d') return 90;
  return null;
}

/** LOCAL day of a SQLite timestamp: `datetime('now')` writes UTC with no zone marker, so a zoneless string parses as UTC. Unreadable stamps return null and are never assigned to any day. */
export function sessionLocalDay(startedAt: string, utcOffset?: string): string | null {
  if (!startedAt) return null;
  let timestamp = startedAt.trim();
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(timestamp)) {
    timestamp = timestamp.includes('T') ? `${timestamp}Z` : `${timestamp.replace(' ', 'T')}Z`;
  }
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) return null;
  return resolveLocalDay(parsed, utcOffset).day;
}

export interface SessionTotals {
  studyMinutes: number;
  sessionsCompleted: number;
  flashcardsReviewed: number;
  questionsAnswered: number;
  correctAnswers: number;
}

function emptyTotals(): SessionTotals {
  return {
    studyMinutes: 0,
    sessionsCompleted: 0,
    flashcardsReviewed: 0,
    questionsAnswered: 0,
    correctAnswers: 0
  };
}

function addToTotals(totals: SessionTotals, session: LearningSession): void {
  totals.studyMinutes += session.duration_minutes || 0;
  totals.sessionsCompleted += 1;
  totals.flashcardsReviewed += session.cards_reviewed || 0;
  totals.questionsAnswered += session.questions_answered || 0;
  totals.correctAnswers += session.correct_answers || 0;
}

export interface RangeWindow {
  start: string | null;
  end: string | null;
}

export function resolveRangeWindows(range: AnalyticsRange, today: string): {
  current: RangeWindow;
  previous: RangeWindow | null;
} {
  const days = rangeDayCount(range);
  if (days === null) {
    return { current: { start: null, end: null }, previous: null };
  }
  const start = shiftIsoDay(today, -(days - 1));
  const prevEnd = shiftIsoDay(start, -1);
  const prevStart = shiftIsoDay(prevEnd, -(days - 1));
  return {
    current: { start, end: today },
    previous: { start: prevStart, end: prevEnd }
  };
}

export function filterSessionsByWindow(
  sessions: readonly LearningSession[],
  window: RangeWindow | null,
  utcOffset?: string
): LearningSession[] {
  if (!window || (!window.start && !window.end)) return [...sessions];
  const out: LearningSession[] = [];
  for (const session of sessions) {
    const day = sessionLocalDay(session.started_at, utcOffset);
    if (!day) continue;
    if (window.start && day < window.start) continue;
    if (window.end && day > window.end) continue;
    out.push(session);
  }
  return out;
}

export function accuracyPercent(questionsAnswered: number, correctAnswers: number): number | null {
  if (!questionsAnswered || questionsAnswered <= 0) return null;
  const correct = Math.min(Math.max(correctAnswers, 0), questionsAnswered);
  return Math.round((correct / questionsAnswered) * 100);
}

export interface AnalyticsOverview {
  range: AnalyticsRange;
  daysInRange: number | null;
  studyMinutes: number;
  activeDays: number;
  sessionsCompleted: number;
  flashcardsReviewed: number;
  questionsAnswered: number;
  correctAnswers: number;
  accuracyPercent: number | null;
  streakDays: number;
  avgMinutesPerActiveDay: number;
}

export function computeAnalyticsOverview(
  sessions: readonly LearningSession[],
  range: AnalyticsRange,
  today: string,
  streakDays: number,
  utcOffset?: string
): AnalyticsOverview {
  const { current } = resolveRangeWindows(range, today);
  const inRange = filterSessionsByWindow(sessions, current, utcOffset);

  const totals = emptyTotals();
  const activeDays = new Set<string>();
  for (const session of inRange) {
    const day = sessionLocalDay(session.started_at, utcOffset);
    if (day) activeDays.add(day);
    addToTotals(totals, session);
  }

  return {
    range,
    daysInRange: rangeDayCount(range),
    studyMinutes: totals.studyMinutes,
    activeDays: activeDays.size,
    sessionsCompleted: totals.sessionsCompleted,
    flashcardsReviewed: totals.flashcardsReviewed,
    questionsAnswered: totals.questionsAnswered,
    correctAnswers: totals.correctAnswers,
    accuracyPercent: accuracyPercent(totals.questionsAnswered, totals.correctAnswers),
    streakDays,
    avgMinutesPerActiveDay:
      activeDays.size > 0 ? Math.round((totals.studyMinutes / activeDays.size) * 10) / 10 : 0
  };
}

export interface PeriodComparison {
  current: SessionTotals;
  previous: SessionTotals | null;
  deltaMinutes: number | null;
  deltaPercent: number | null;
}

/** With a zero-minute previous period, `deltaPercent` is null: an invented "+100%" would be noise, not information. */
export function computeRangeComparison(
  sessions: readonly LearningSession[],
  range: AnalyticsRange,
  today: string,
  utcOffset?: string
): PeriodComparison {
  const { current, previous } = resolveRangeWindows(range, today);
  const currentTotals = emptyTotals();
  for (const session of filterSessionsByWindow(sessions, current, utcOffset)) {
    addToTotals(currentTotals, session);
  }

  if (!previous) {
    return { current: currentTotals, previous: null, deltaMinutes: null, deltaPercent: null };
  }

  const previousTotals = emptyTotals();
  for (const session of filterSessionsByWindow(sessions, previous, utcOffset)) {
    addToTotals(previousTotals, session);
  }

  const deltaMinutes = currentTotals.studyMinutes - previousTotals.studyMinutes;
  const deltaPercent =
    previousTotals.studyMinutes > 0
      ? Math.round((deltaMinutes / previousTotals.studyMinutes) * 100)
      : null;

  return { current: currentTotals, previous: previousTotals, deltaMinutes, deltaPercent };
}

export interface ResourceActivityRow {
  resourceId: string | null;
  label: string;
  minutes: number;
  reviews: number;
  sessions: number;
}

export function computeResourceActivity(
  sessions: readonly LearningSession[],
  range: AnalyticsRange,
  today: string,
  utcOffset?: string,
  lang: LanguageCode = 'es'
): ResourceActivityRow[] {
  const { current } = resolveRangeWindows(range, today);
  const rows = new Map<string, ResourceActivityRow>();

  for (const session of filterSessionsByWindow(sessions, current, utcOffset)) {
    const key = session.resource_id || `__general__:${session.resource_title || 'general'}`;
    const label =
      session.resource_title || session.lesson_title || translateKey(lang, 'analytics.general');
    const row = rows.get(key) ?? {
      resourceId: session.resource_id ?? null,
      label,
      minutes: 0,
      reviews: 0,
      sessions: 0
    };
    row.minutes += session.duration_minutes || 0;
    row.reviews += (session.cards_reviewed || 0) + (session.questions_answered || 0);
    row.sessions += 1;
    rows.set(key, row);
  }

  return [...rows.values()].sort(
    (a, b) => b.minutes - a.minutes || b.reviews - a.reviews || a.label.localeCompare(b.label)
  );
}

export function generateDailyActivitySeries(
  history: Array<{ date: string; minutes: number; reviews: number }>,
  range: TimeRangeFilter,
  todayStr: string,
  lang: LanguageCode = 'es'
): DailyActivityPoint[] {
  const daysCount = range === '7d' ? 7 : range === '30d' ? 30 : range === '90d' ? 90 : 0;
  const historyMap = new Map<string, { minutes: number; reviews: number }>();
  for (const h of history) {
    const existing = historyMap.get(h.date) || { minutes: 0, reviews: 0 };
    historyMap.set(h.date, {
      minutes: existing.minutes + h.minutes,
      reviews: existing.reviews + h.reviews
    });
  }

  const formatShortLabel = (isoDate: string): string => {
    const parts = isoDate.split('-');
    if (parts.length < 3) return isoDate;
    const [, mm, dd] = parts;
    const monthNames: Record<string, string> = {
      '01': translateKey(lang, 'chart.month.01'), '02': translateKey(lang, 'chart.month.02'),
      '03': translateKey(lang, 'chart.month.03'), '04': translateKey(lang, 'chart.month.04'),
      '05': translateKey(lang, 'chart.month.05'), '06': translateKey(lang, 'chart.month.06'),
      '07': translateKey(lang, 'chart.month.07'), '08': translateKey(lang, 'chart.month.08'),
      '09': translateKey(lang, 'chart.month.09'), '10': translateKey(lang, 'chart.month.10'),
      '11': translateKey(lang, 'chart.month.11'), '12': translateKey(lang, 'chart.month.12')
    };
    return `${dd} ${monthNames[mm] || mm}`;
  };

  if (daysCount > 0) {
    const points: DailyActivityPoint[] = [];
    const baseDate = new Date(`${todayStr}T00:00:00Z`);

    for (let i = daysCount - 1; i >= 0; i--) {
      const d = new Date(baseDate.getTime() - i * 86_400_000);
      const iso = d.toISOString().slice(0, 10);
      const data = historyMap.get(iso) || { minutes: 0, reviews: 0 };
      points.push({
        date: iso,
        label: formatShortLabel(iso),
        minutes: data.minutes,
        reviews: data.reviews
      });
    }
    return points;
  }

  const allDates = Array.from(historyMap.keys()).sort();
  if (allDates.length === 0) {
    return [{
      date: todayStr,
      label: formatShortLabel(todayStr),
      minutes: 0,
      reviews: 0
    }];
  }

  return allDates.map(iso => {
    const data = historyMap.get(iso)!;
    return {
      date: iso,
      label: formatShortLabel(iso),
      minutes: data.minutes,
      reviews: data.reviews
    };
  });
}

export function buildDailySeries(
  sessions: readonly LearningSession[],
  range: AnalyticsRange,
  today: string,
  utcOffset?: string,
  lang: LanguageCode = 'es'
): DailyActivityPoint[] {
  const { current } = resolveRangeWindows(range, today);
  const historyMap = new Map<string, { minutes: number; reviews: number }>();

  for (const session of filterSessionsByWindow(sessions, current, utcOffset)) {
    const day = sessionLocalDay(session.started_at, utcOffset);
    if (!day) continue;
    const entry = historyMap.get(day) || { minutes: 0, reviews: 0 };
    entry.minutes += session.duration_minutes || 0;
    entry.reviews += (session.cards_reviewed || 0) + (session.questions_answered || 0);
    historyMap.set(day, entry);
  }

  const history = [...historyMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, data]) => ({ date, minutes: data.minutes, reviews: data.reviews }));

  return generateDailyActivitySeries(history, range, today, lang);
}


export interface CourseProgressOverview {
  total: number;
  completed: number;
  inProgress: number;
  notStarted: number;
  lessonsCompleted: number;
  lessonsTotal: number;
  lessonPercent: number | null;
}

export interface BookProgressOverview {
  total: number;
  reading: number;
  finished: number;
  booksWithPageCount: number;
  pagesRead: number;
  pagesTotal: number;
  pagePercent: number | null;
}

export interface ContentProgressOverview {
  courses: CourseProgressOverview;
  books: BookProgressOverview;
  practice: PracticeWorkSummary;
}

/** Each collection measures its own and they NEVER blend into one percent: courses count lessons, books count pages, practice work counts finished pieces. */
export function computeContentProgress(
  courses: readonly Course[],
  books: readonly Book[],
  practice: readonly PracticeWork[]
): ContentProgressOverview {
  const course: CourseProgressOverview = {
    total: courses.length,
    completed: 0,
    inProgress: 0,
    notStarted: 0,
    lessonsCompleted: 0,
    lessonsTotal: 0,
    lessonPercent: null
  };

  for (const item of courses) {
    if (item.status === 'COMPLETED') course.completed += 1;
    else if (item.status === 'IN_PROGRESS') course.inProgress += 1;
    else course.notStarted += 1;

    const total = item.total_lessons ?? 0;
    if (total > 0) {
      course.lessonsTotal += total;
      course.lessonsCompleted += Math.min(item.completed_lessons ?? 0, total);
    }
  }
  if (course.lessonsTotal > 0) {
    course.lessonPercent = Math.round((course.lessonsCompleted / course.lessonsTotal) * 100);
  }

  const book: BookProgressOverview = {
    total: books.length,
    reading: 0,
    finished: 0,
    booksWithPageCount: 0,
    pagesRead: 0,
    pagesTotal: 0,
    pagePercent: null
  };

  for (const item of books) {
    const pageCount = item.page_count ?? 0;
    if (item.status === 'COMPLETED' || (pageCount > 0 && (item.current_page ?? 0) >= pageCount)) {
      book.finished += 1;
    } else if ((item.current_page ?? 0) > 0) {
      book.reading += 1;
    }
    if (pageCount > 0) {
      book.booksWithPageCount += 1;
      book.pagesTotal += pageCount;
      book.pagesRead += Math.min(item.current_page ?? 0, pageCount);
    }
  }
  if (book.pagesTotal > 0) {
    book.pagePercent = Math.round((book.pagesRead / book.pagesTotal) * 100);
  }

  return { courses: course, books: book, practice: summarizePracticeWork(practice) };
}

export interface RecentActivityEntry {
  session: LearningSession;
  day: string | null;
}

export function recentActivity(
  sessions: readonly LearningSession[],
  limit: number,
  utcOffset?: string
): RecentActivityEntry[] {
  return [...sessions]
    .map((session) => ({ session, day: sessionLocalDay(session.started_at, utcOffset) }))
    .sort((a, b) => (b.session.started_at || '').localeCompare(a.session.started_at || ''))
    .slice(0, Math.max(0, limit));
}
