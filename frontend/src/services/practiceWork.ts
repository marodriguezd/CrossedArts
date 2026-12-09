import type { PracticeChecklistItem, PracticeWork, PracticeWorkKind, PracticeWorkStatus } from '../types/models.ts';
import { computeContentHash } from '../lib/localEmbeddings/chunking.ts';

import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';
export const PRACTICE_WORK_KIND_LABELS: Record<PracticeWorkKind, string> = {
  exercise: translateKey('es', 'practice.kind.exercise'),
  project: translateKey('es', 'practice.kind.project'),
  essay: translateKey('es', 'practice.kind.essay'),
  drawing: translateKey('es', 'practice.kind.drawing'),
  code: translateKey('es', 'practice.kind.code'),
  other: translateKey('es', 'practice.kind.other')
};

export const PRACTICE_WORK_KINDS: PracticeWorkKind[] = [
  'exercise',
  'project',
  'essay',
  'drawing',
  'code',
  'other'
];

export const PRACTICE_WORK_STATUS_LABELS: Record<
  PracticeWorkStatus,
  { text: string; tone: 'neutral' | 'accent' | 'success' }
> = {
  PLANNED: { text: translateKey('es', 'practice.status.PLANNED'), tone: 'neutral' },
  IN_PROGRESS: { text: translateKey('es', 'practice.status.IN_PROGRESS'), tone: 'accent' },
  DONE: { text: translateKey('es', 'practice.status.DONE'), tone: 'success' }
};

export const PRACTICE_WORK_STATUSES: PracticeWorkStatus[] = ['PLANNED', 'IN_PROGRESS', 'DONE'];

export function nextPracticeWorkStatus(status: PracticeWorkStatus): PracticeWorkStatus {
  if (status === 'PLANNED') return 'IN_PROGRESS';
  if (status === 'IN_PROGRESS') return 'DONE';
  return 'PLANNED';
}

export interface PracticeWorkDraft {
  title: string;
  kind?: PracticeWorkKind;
  status?: PracticeWorkStatus;
  description?: string;
  notes?: string;
  resource_id?: string | null;
  lesson_id?: string | null;
  concept_id?: string | null;
  self_rating?: number | null;
  content?: string | null;
  checklist?: PracticeChecklistItem[] | null;
}

export interface PracticeWorkValidation {
  ok: boolean;
  error?: string;
}

/** Validation: 1. Title required (the only thing users see in lists). 2. Work must LINK to learning (resource, lesson or concept): orphan artifacts cannot be explored or reviewed. 3. Self-ratings run 0-5 (SM-2 scale). 4. `blob:` URLs are never accepted as persisted artifacts. */
export function validatePracticeWorkDraft(
  draft: PracticeWorkDraft,
  lang: LanguageCode = 'es'
): PracticeWorkValidation {
  if (!draft.title || !draft.title.trim()) {
    return { ok: false, error: translateKey(lang, 'practice.errTitle') };
  }

  const linked = Boolean(draft.resource_id || draft.lesson_id || draft.concept_id);
  if (!linked) {
    return { ok: false, error: translateKey(lang, 'practice.errLink') };
  }

  if (draft.self_rating !== undefined && draft.self_rating !== null) {
    const rating = draft.self_rating;
    if (!Number.isFinite(rating) || rating < 0 || rating > 5) {
      return { ok: false, error: translateKey(lang, 'practice.errRating') };
    }
  }

  const artifact = (draft as { artifact_url?: string | null }).artifact_url;
  if (artifact && artifact.startsWith('blob:')) {
    return { ok: false, error: translateKey(lang, 'practice.errBlob') };
  }

  if (draft.checklist !== undefined && draft.checklist !== null) {
    if (!Array.isArray(draft.checklist)) {
      return { ok: false, error: translateKey(lang, 'practice.errChecklistFormat') };
    }
    if (draft.checklist.length > MAX_CHECKLIST_ITEMS) {
      return {
        ok: false,
        error: translateKey(lang, 'practice.errChecklistMax', { n: MAX_CHECKLIST_ITEMS })
      };
    }
    for (const item of draft.checklist) {
      if (!item || typeof item.text !== 'string' || !item.text.trim()) {
        return { ok: false, error: translateKey(lang, 'practice.errChecklistItem') };
      }
    }
  }

  if (draft.content !== undefined && draft.content !== null && typeof draft.content !== 'string') {
    return { ok: false, error: translateKey(lang, 'practice.errContent') };
  }

  return { ok: true };
}

export const MAX_CHECKLIST_ITEMS = 100;

/** DETERMINISTIC checklist id, derived from CONTENT and POSITION. It used to synthesize with `Math.random()`, so two reads of the same persisted text produced different ids: identity was unstable, React re-rendered, and id-based dedup was useless. */
export function deterministicChecklistItemId(text: string, index: number): string {
  return `chk_${index}_${computeContentHash(text)}`;
}

/** Id for a NEW UI-added item: no clock or randomness — derived from position and text, disambiguated with an incremental suffix only when the id already exists. */
export function nextChecklistItemId(existing: readonly PracticeChecklistItem[], text: string): string {
  const taken = new Set(existing.map(item => item.id));
  const index = existing.length;
  const base = deterministicChecklistItemId(text, index);
  if (!taken.has(base)) return base;

  let suffix = 2;
  while (taken.has(`${base}_${suffix}`)) suffix++;
  return `${base}_${suffix}`;
}

/** Returns `null` for unusable persisted values: the row is neither dropped nor given an invented list; it counts as "no list". Deterministic: parsing the same input twice yields the same logical items. */
export function parsePracticeChecklist(raw: unknown): PracticeChecklistItem[] | null {
  if (raw === null || raw === undefined || raw === '') return null;
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(parsed)) return null;

  const items: PracticeChecklistItem[] = [];
  for (let index = 0; index < parsed.length; index++) {
    const entry = parsed[index];
    if (!entry || typeof entry !== 'object') continue;
    const text = (entry as { text?: unknown }).text;
    if (typeof text !== 'string' || !text.trim()) continue;
    const explicitId = (entry as { id?: unknown }).id;
    // Explicit ids are preserved; synthesis (deterministic) only covers legacy
    // rows that lacked one.
    const id = typeof explicitId === 'string' && explicitId
      ? explicitId
      : deterministicChecklistItemId(String(text), index);
    items.push({
      id,
      text: String(text),
      done: Boolean((entry as { done?: unknown }).done)
    });
  }
  return items;
}

export function serializePracticeChecklist(items: PracticeChecklistItem[] | null | undefined): string | null {
  if (!items || items.length === 0) return null;
  return JSON.stringify(items);
}

export interface ChecklistSummary {
  total: number;
  done: number;
  percent: number;
}

export function summarizeChecklist(items: PracticeChecklistItem[] | null | undefined): ChecklistSummary {
  const list = items ?? [];
  const done = list.filter(item => item.done).length;
  return {
    total: list.length,
    done,
    percent: list.length > 0 ? Math.round((done / list.length) * 100) : 0
  };
}

export interface PracticeWorkSummary {
  total: number;
  done: number;
  inProgress: number;
  planned: number;
  completionPercent: number;
}

export function summarizePracticeWork(items: readonly PracticeWork[]): PracticeWorkSummary {
  const done = items.filter((item) => item.status === 'DONE').length;
  const inProgress = items.filter((item) => item.status === 'IN_PROGRESS').length;
  const planned = items.filter((item) => item.status === 'PLANNED').length;
  return {
    total: items.length,
    done,
    inProgress,
    planned,
    completionPercent: items.length > 0 ? Math.round((done / items.length) * 100) : 0
  };
}

export function practiceWorkKindLabel(kind?: string, lang: LanguageCode = 'es'): string {
  if (kind && kind in PRACTICE_WORK_KIND_LABELS) {
    return translateKey(lang, `practice.kind.${kind}`);
  }
  return translateKey(lang, 'practice.kind.other');
}

export function practiceWorkStatusLabel(status?: string, lang: LanguageCode = 'es'): string {
  if (status && status in PRACTICE_WORK_STATUS_LABELS) {
    return translateKey(lang, `practice.status.${status}`);
  }
  return translateKey(lang, 'practice.status.PLANNED');
}
