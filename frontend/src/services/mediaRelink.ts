/**
 * Relink of local media after restoring a backup.
 *
 * A backup carries the lesson rows (including `media_url`) but never the
 * video/audio files: those live on the user's disk. After a restore the
 * lessons are new rows, so the in-memory folder match built before the
 * restore no longer applies. This module re-matches the already mounted
 * media folder against the restored lessons and describes what is left
 * without video, so the UI can warn instead of leaving every lesson
 * silently unplayable until the user re-links the folder by hand.
 *
 * The logic is pure given a `MediaRelinkSource` (the real
 * `localMediaService` in production, a stub in tests). It never throws for
 * a missing folder: that is a normal state with its own guidance message.
 */

import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';
import {
  localMediaService,
  type MatchCandidate,
  type MediaScanReport
} from './localMediaService.ts';

/** Minimal shape of a course hierarchy as returned by `dao.getCoursesWithModules()`. */
export interface CourseWithLessons {
  modules?: Array<{
    lessons?: Array<{ id: string; title: string; media_url?: string }>;
  }>;
}

/** The only surface `assessMediaRelink` needs from the media service. */
export interface MediaRelinkSource {
  hasActiveFolder(): boolean;
  relinkLessons(lessons: MatchCandidate[]): {
    report: MediaScanReport;
    unlinkedLessons: MatchCandidate[];
  } | null;
}

/**
 * Flattens a course hierarchy into the match candidates the media service
 * understands. Lessons without an id cannot be matched and are skipped.
 */
export function collectLessonCandidates(courses: CourseWithLessons[]): MatchCandidate[] {
  const candidates: MatchCandidate[] = [];
  for (const course of courses) {
    if (!course.modules) continue;
    for (const module of course.modules) {
      if (!module.lessons) continue;
      for (const lesson of module.lessons) {
        if (!lesson.id) continue;
        candidates.push({ id: lesson.id, title: lesson.title ?? '', media_url: lesson.media_url });
      }
    }
  }
  return candidates;
}

export type MediaRelinkOutcome =
  | { status: 'nothing-to-relink' }
  | { status: 'no-folder'; lessonsWithMedia: number }
  | { status: 'empty-folder'; lessonsWithMedia: number }
  | {
      status: 'relinked';
      linkedCount: number;
      totalWithMedia: number;
      unlinkedLessons: MatchCandidate[];
    };

const hasRecordedMedia = (lesson: MatchCandidate): boolean =>
  (lesson.media_url ?? '').trim() !== '';

/**
 * Re-matches the mounted media folder against the given lessons and reports
 * the outcome. Only lessons with a recorded `media_url` count as "with
 * media": a lesson that never had a video is not "left without" one, and a
 * title-only match does not inflate the relinked count.
 */
export function assessMediaRelink(
  lessons: MatchCandidate[],
  source: MediaRelinkSource = localMediaService
): MediaRelinkOutcome {
  const withMedia = lessons.filter(hasRecordedMedia);
  // The rematch always runs when a folder is mounted, even when no lesson
  // has a recorded media_url: a title-only match can still link a file for
  // playback. Only the REPORT is limited to lessons with recorded media.
  if (!source.hasActiveFolder()) {
    if (withMedia.length === 0) return { status: 'nothing-to-relink' };
    return { status: 'no-folder', lessonsWithMedia: withMedia.length };
  }
  const relinked = source.relinkLessons(lessons);
  if (!relinked) {
    if (withMedia.length === 0) return { status: 'nothing-to-relink' };
    return { status: 'empty-folder', lessonsWithMedia: withMedia.length };
  }
  if (withMedia.length === 0) return { status: 'nothing-to-relink' };
  const unlinkedWithMedia = relinked.unlinkedLessons.filter(hasRecordedMedia);
  return {
    status: 'relinked',
    linkedCount: withMedia.length - unlinkedWithMedia.length,
    totalWithMedia: withMedia.length,
    unlinkedLessons: unlinkedWithMedia
  };
}

/**
 * Renders the outcome as the notice the user sees after a restore, or null
 * when there is nothing worth saying (no lesson had recorded media). The
 * warning names up to three unlinked lessons so the user can tell at a
 * glance which videos are missing.
 */
export function describeMediaRelink(
  outcome: MediaRelinkOutcome,
  lang: LanguageCode
): { tone: 'success' | 'warning'; text: string } | null {
  switch (outcome.status) {
    case 'nothing-to-relink':
      return null;
    case 'no-folder':
      return {
        tone: 'warning',
        text: translateKey(lang, 'media.relinkNoFolder', { count: outcome.lessonsWithMedia })
      };
    case 'empty-folder':
      return {
        tone: 'warning',
        text: translateKey(lang, 'media.relinkEmptyFolder', { count: outcome.lessonsWithMedia })
      };
    case 'relinked': {
      if (outcome.unlinkedLessons.length === 0) {
        return {
          tone: 'success',
          text: translateKey(lang, 'media.relinkRestored', {
            linked: outcome.linkedCount,
            total: outcome.totalWithMedia
          })
        };
      }
      const shown = outcome.unlinkedLessons.slice(0, 3);
      const titles = shown.map(l => l.title || l.id).join(', ');
      const remaining = outcome.unlinkedLessons.length - shown.length;
      const more =
        remaining > 0 ? translateKey(lang, 'media.relinkMore', { count: remaining }) : '';
      return {
        tone: 'warning',
        text: translateKey(lang, 'media.relinkUnlinked', {
          count: outcome.unlinkedLessons.length,
          titles,
          more
        })
      };
    }
  }
}
