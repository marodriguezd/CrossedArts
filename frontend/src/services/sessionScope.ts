/**
 * Session-scope contract: AGENTS.md §3b. Scope derives from the present
 * anchors, never from missing data.
 *
 * Trap: `ON DELETE SET NULL` can unlink the lesson of an ALREADY FINISHED
 * session (history is preserved); the effective scope then re-derives from
 * the remaining anchors, so the UI never shows "Lesson" for a session whose
 * lesson can no longer be opened.
 */

import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';

export type StudySessionScope = 'global' | 'resource' | 'lesson';

export const STUDY_SESSION_SCOPES: readonly StudySessionScope[] = ['global', 'resource', 'lesson'] as const;

export interface StudySessionScopeInput {
  resourceId?: string | null;
  lessonId?: string | null;
}

/** The lesson is the most specific scope and outranks the resource. */
export function resolveStudySessionScope(input: StudySessionScopeInput): StudySessionScope {
  if (input.lessonId) return 'lesson';
  if (input.resourceId) return 'resource';
  return 'global';
}

export function resolveEffectiveStudySessionScope(
  declaredScope: StudySessionScope | undefined,
  input: StudySessionScopeInput
): StudySessionScope {
  const derived = resolveStudySessionScope(input);
  if (!declaredScope) return derived;
  if (declaredScope === 'lesson' && !input.lessonId) return derived;
  if (declaredScope === 'resource' && !input.resourceId) return derived;
  if (declaredScope === 'global' && (input.resourceId || input.lessonId)) return derived;
  return declaredScope;
}

export function isGlobalStudySessionScope(scope: StudySessionScope): boolean {
  return scope === 'global';
}

export interface StudySessionScopeConsistency {
  ok: boolean;
  error?: string;
}

export function validateStudySessionScope(
  scope: StudySessionScope,
  input: StudySessionScopeInput,
  lang: LanguageCode = 'es'
): StudySessionScopeConsistency {
  const hasResource = Boolean(input.resourceId);
  const hasLesson = Boolean(input.lessonId);

  if (scope === 'global') {
    if (hasResource || hasLesson) {
      return {
        ok: false,
        error: translateKey(lang, 'scope.globalLeak')
      };
    }
    return { ok: true };
  }

  if (scope === 'resource') {
    if (!hasResource) {
      return { ok: false, error: translateKey(lang, 'scope.needResource') };
    }
    if (hasLesson) {
      return {
        ok: false,
        error: translateKey(lang, 'scope.noLesson')
      };
    }
    return { ok: true };
  }

  if (!hasLesson) {
    return { ok: false, error: translateKey(lang, 'scope.needLesson') };
  }
  return { ok: true };
}

/** Localized scope label. Never empty: an unknown scope falls back to global. */
export function studySessionScopeLabel(scope: StudySessionScope, lang: LanguageCode = 'es'): string {
  switch (scope) {
    case 'lesson':
      return translateKey(lang, 'scope.lesson');
    case 'resource':
      return translateKey(lang, 'scope.resource');
    case 'global':
    default:
      return translateKey(lang, 'scope.global');
  }
}

export interface StudySessionScopeDescriptionInput {
  scope: StudySessionScope;
  resourceTitle?: string | null;
  lessonTitle?: string | null;
}

export function describeStudySessionScope(input: StudySessionScopeDescriptionInput, lang: LanguageCode = 'es'): string {
  const { scope, resourceTitle, lessonTitle } = input;
  if (scope === 'lesson') {
    const parts = [resourceTitle, lessonTitle].filter(Boolean);
    return parts.length ? parts.join(' › ') : studySessionScopeLabel(scope, lang);
  }
  if (scope === 'resource') {
    return resourceTitle || studySessionScopeLabel(scope, lang);
  }
  return studySessionScopeLabel(scope, lang);
}