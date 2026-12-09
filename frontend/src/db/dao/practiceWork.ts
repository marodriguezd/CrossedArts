/**
 * Practice work: learner-PRODUCED evidence.
 *
 * A first-class knowledge source, not a resource appendix: linked with
 * `ON DELETE SET NULL` so reorganizing the library never destroys user work.
 *
 * Writes are validated HERE, in the DAO, not only in the panel: any caller
 * (panel, command palette, future import paths) gets the same rules, and a
 * rejected write never touches the database. The rules mirror the panel's
 * `validatePracticeWorkDraft` (services/practiceWork.ts) with two deliberate
 * differences, both documented on the validators below:
 * - no mandatory linkage on create (the schema allows orphan artifacts);
 * - kind/status enums are checked (the UI validator trusts its controls).
 */
import { translateKey } from '../../i18n/dictionaries.ts';
import { daoLang } from '../daoLanguage.ts';
import { platformAdapter, type DatabaseHandle } from '../../platform/index.ts';
import {
  MAX_CHECKLIST_ITEMS,
  PRACTICE_WORK_KINDS,
  PRACTICE_WORK_STATUSES,
  serializePracticeChecklist
} from '../../services/practiceWork.ts';
import { PRACTICE_WORK_ORDER_SQL, PRACTICE_WORK_COLUMNS } from './practiceWorkQueries.ts';
import { mapPracticeWorkRow } from './sqlRows.ts';
import type { PracticeWork } from '../../types/models.ts';

type PracticeWorkDb = DatabaseHandle;

/**
 * Error thrown when a practice-work write fails DAO validation. The message
 * is a localized, user-facing string from the dictionaries, so the panel can
 * show it directly; any other failure (SQLite, stale write) keeps its own
 * error and the panel falls back to a generic message.
 */
export class PracticeWorkValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PracticeWorkValidationError';
  }
}

function validationError(key: string, params?: Record<string, string | number>): never {
  throw new PracticeWorkValidationError(translateKey(daoLang(), key, params));
}

/** Type failure on a scalar column, reusing the parameterized backup message. */
function badType(row: string, column: string, expected: string): never {
  validationError('backup.err.badType', { row, table: 'practice_work', column, expected });
}

type PracticeWorkAnchor = 'resource_id' | 'lesson_id' | 'concept_id';

/**
 * Parent table and "gone" message per anchor. A non-null anchor must
 * reference a real row: the schema enforces it with a foreign key, but the
 * DAO checks first so the failure names the anchor instead of surfacing
 * SQLite's bare `FOREIGN KEY constraint failed`.
 */
const ANCHOR_PARENTS: Record<PracticeWorkAnchor, { table: string; messageKey: string }> = {
  resource_id: { table: 'learning_resource', messageKey: 'res.goneError' },
  lesson_id: { table: 'lesson', messageKey: 'dao.err.lessonGone' },
  concept_id: { table: 'concept', messageKey: 'dao.err.conceptGone' }
};

const ANCHOR_KEYS = Object.keys(ANCHOR_PARENTS) as PracticeWorkAnchor[];

function assertAnchorsExist(
  db: PracticeWorkDb,
  anchors: Partial<Record<PracticeWorkAnchor, unknown>>,
  row: string
): void {
  for (const key of ANCHOR_KEYS) {
    const id = anchors[key];
    // Null, undefined and '' all mean "no anchor" (add normalizes with `|| null`).
    if (id === null || id === undefined || id === '') continue;
    if (typeof id !== 'string') badType(row, key, 'string');
    const { table, messageKey } = ANCHOR_PARENTS[key];
    const found = db.exec(`SELECT 1 FROM ${table} WHERE id = ? LIMIT 1`, [id]);
    if (!found.length || !found[0].values.length) validationError(messageKey);
  }
}

function assertTitle(value: unknown, row: string): void {
  if (value === null || value === undefined) validationError('practice.errTitle');
  if (typeof value !== 'string') badType(row, 'title', 'string');
  if (!value.trim()) validationError('practice.errTitle');
}

function assertOptionalText(value: unknown, row: string, column: string): void {
  if (value === null || value === undefined) return;
  if (typeof value !== 'string') badType(row, column, 'string');
}

function assertKind(value: unknown, row: string): void {
  if (value === null || value === undefined) return;
  if (typeof value !== 'string' || !(PRACTICE_WORK_KINDS as readonly string[]).includes(value)) {
    validationError('backup.err.badEnum', {
      row,
      table: 'practice_work',
      column: 'kind',
      value: String(value),
      allowed: PRACTICE_WORK_KINDS.join(', ')
    });
  }
}

function assertStatus(value: unknown, row: string): void {
  if (value === null || value === undefined) return;
  if (typeof value !== 'string' || !(PRACTICE_WORK_STATUSES as readonly string[]).includes(value)) {
    validationError('backup.err.badEnum', {
      row,
      table: 'practice_work',
      column: 'status',
      value: String(value),
      allowed: PRACTICE_WORK_STATUSES.join(', ')
    });
  }
}

function assertSelfRating(value: unknown): void {
  if (value === null || value === undefined) return;
  // Same scale as the UI validator (and SM-2): a finite number from 0 to 5.
  // An integer is not required: the UI rule is the range, and the column
  // stores whatever SQLite's INTEGER affinity keeps.
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 5) {
    validationError('practice.errRating');
  }
}

function assertArtifactUrl(value: unknown, row: string): void {
  if (value === null || value === undefined) return;
  if (typeof value !== 'string') badType(row, 'artifact_url', 'string');
  if (value.startsWith('blob:')) validationError('practice.errBlob');
}

function assertContent(value: unknown): void {
  if (value === null || value === undefined) return;
  if (typeof value !== 'string') validationError('practice.errContent');
}

function assertChecklist(value: unknown): void {
  if (value === null || value === undefined) return;
  if (!Array.isArray(value)) validationError('practice.errChecklistFormat');
  if (value.length > MAX_CHECKLIST_ITEMS) {
    validationError('practice.errChecklistMax', { n: MAX_CHECKLIST_ITEMS });
  }
  for (const item of value) {
    if (!item || typeof item !== 'object') validationError('practice.errChecklistFormat');
    const entry = item as { text?: unknown; id?: unknown; done?: unknown };
    if (typeof entry.text !== 'string' || !entry.text.trim()) {
      validationError('practice.errChecklistItem');
    }
    // An absent id/done is tolerated (the reader synthesizes ids and
    // defaults `done` to false); a present one must have the right type.
    if (entry.id !== undefined && entry.id !== null &&
        (typeof entry.id !== 'string' || !entry.id)) {
      validationError('practice.errChecklistFormat');
    }
    if (entry.done !== undefined && entry.done !== null && typeof entry.done !== 'boolean') {
      validationError('practice.errChecklistFormat');
    }
  }
}

/**
 * Validates a full create payload. Mirrors the panel's
 * `validatePracticeWorkDraft` rules (title, rating 0-5, no `blob:`
 * artifacts, checklist shape and cap, text content) plus the enum domains
 * and anchor existence the UI trusts its controls for.
 *
 * Deliberately NOT mirrored: the UI's "at least one anchor" rule. The
 * schema allows orphan practice work on purpose (`ON DELETE SET NULL`:
 * deleting a resource must not destroy the learner's work), so a row with
 * no anchor is a legal state — and the search suite creates unlinked work.
 * Linkage stays a panel rule, where a resource is always in context.
 */
function assertPracticeWorkCreateValid(db: PracticeWorkDb, work: Partial<PracticeWork>): void {
  const row = typeof work.id === 'string' && work.id ? work.id : 'new';
  if (work.id !== undefined && typeof work.id !== 'string') badType(row, 'id', 'string');
  assertTitle(work.title, row);
  assertKind(work.kind, row);
  assertStatus(work.status, row);
  assertOptionalText(work.description, row, 'description');
  assertOptionalText(work.notes, row, 'notes');
  assertArtifactUrl(work.artifact_url, row);
  assertSelfRating(work.self_rating);
  assertOptionalText(work.completed_at, row, 'completed_at');
  assertContent(work.content);
  assertChecklist(work.checklist);
  assertAnchorsExist(db, work, row);
}

/**
 * Validates only the fields present in a partial update, against the same
 * per-field rules as a create. Linkage is NOT re-checked on the merged row:
 * an artifact orphaned by a parent delete stays editable (its checklist,
 * rating and content must remain writable), and unsetting the last anchor
 * is the same legal state a delete produces.
 */
function assertPracticeWorkPatchValid(
  db: PracticeWorkDb,
  id: string,
  fields: Partial<Omit<PracticeWork, 'id' | 'created_at'>>
): void {
  if ('title' in fields) assertTitle(fields.title, id);
  if ('description' in fields) assertOptionalText(fields.description, id, 'description');
  if ('notes' in fields) assertOptionalText(fields.notes, id, 'notes');
  if ('kind' in fields) assertKind(fields.kind, id);
  if ('status' in fields) assertStatus(fields.status, id);
  if ('artifact_url' in fields) assertArtifactUrl(fields.artifact_url, id);
  if ('self_rating' in fields) assertSelfRating(fields.self_rating);
  if ('completed_at' in fields) assertOptionalText(fields.completed_at, id, 'completed_at');
  if ('content' in fields) assertContent(fields.content);
  if ('checklist' in fields) assertChecklist(fields.checklist);
  if ('resource_id' in fields || 'lesson_id' in fields || 'concept_id' in fields) {
    assertAnchorsExist(db, fields, id);
  }
}

export const practiceWorkDao = {
  async getPracticeWorkIndex(): Promise<Array<{
    practiceId: string;
    practiceTitle: string;
    practiceDescription?: string;
    practiceKind: string;
    practiceStatus: string;
    resourceId?: string;
    lessonId?: string;
    conceptId?: string;
    contextTitle?: string;
  }>> {
    const db = platformAdapter.getDatabase();
    const res = db.exec(`
      SELECT pw.id, pw.title, pw.description, pw.kind, pw.status,
             pw.resource_id, pw.lesson_id, pw.concept_id,
             COALESCE(r.title, c.name, les.title) AS context_title
      FROM practice_work pw
      LEFT JOIN learning_resource r ON pw.resource_id = r.id
      LEFT JOIN concept c ON pw.concept_id = c.id
      LEFT JOIN lesson les ON pw.lesson_id = les.id
      ORDER BY pw.title ASC, pw.id ASC
    `);
    if (!res.length) return [];
    return res[0].values.map((row: any[]) => ({
      practiceId: String(row[0]),
      practiceTitle: String(row[1]),
      practiceDescription: row[2] ? String(row[2]) : undefined,
      practiceKind: String(row[3] || 'other'),
      practiceStatus: String(row[4] || 'PLANNED'),
      resourceId: row[5] ? String(row[5]) : undefined,
      lessonId: row[6] ? String(row[6]) : undefined,
      conceptId: row[7] ? String(row[7]) : undefined,
      contextTitle: row[8] ? String(row[8]) : undefined
    }));
  },
  async getPracticeWorkForResource(resourceId: string, lessonId?: string): Promise<PracticeWork[]> {
    const db = platformAdapter.getDatabase();
    if (!resourceId) return [];
    const res = lessonId
      ? db.exec(
          `SELECT ${PRACTICE_WORK_COLUMNS} FROM practice_work
           WHERE resource_id = ? AND (lesson_id = ? OR lesson_id IS NULL)
           ${PRACTICE_WORK_ORDER_SQL}`,
          [resourceId, lessonId]
        )
      : db.exec(
          `SELECT ${PRACTICE_WORK_COLUMNS} FROM practice_work
           WHERE resource_id = ? ${PRACTICE_WORK_ORDER_SQL}`,
          [resourceId]
        );
    if (!res.length) return [];
    return res[0].values.map(mapPracticeWorkRow);
  },
  async getAllPracticeWork(): Promise<PracticeWork[]> {
    const db = platformAdapter.getDatabase();
    const res = db.exec(`SELECT ${PRACTICE_WORK_COLUMNS} FROM practice_work ${PRACTICE_WORK_ORDER_SQL}`);
    if (!res.length) return [];
    return res[0].values.map(mapPracticeWorkRow);
  },
  async getPracticeWorkById(id: string): Promise<PracticeWork | null> {
    const db = platformAdapter.getDatabase();
    const res = db.exec(`SELECT ${PRACTICE_WORK_COLUMNS} FROM practice_work WHERE id = ?`, [id]);
    if (!res.length || !res[0].values.length) return null;
    return mapPracticeWorkRow(res[0].values[0]);
  },
  async addPracticeWork(work: Partial<PracticeWork>): Promise<string> {
    const db = platformAdapter.getDatabase();
    const id = work.id || 'pw-' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    // Validation runs before any write: a rejected payload leaves no row,
    // and a blank title no longer degrades to a generic fallback title.
    assertPracticeWorkCreateValid(db, { ...work, id });
    const title = (work.title || '').trim();
    db.run(
      `INSERT INTO practice_work
        (id, title, description, resource_id, lesson_id, concept_id, kind, status, artifact_url, notes, self_rating, completed_at, content, checklist)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        title,
        work.description || null,
        work.resource_id || null,
        work.lesson_id || null,
        work.concept_id || null,
        work.kind || 'exercise',
        work.status || 'PLANNED',
        work.artifact_url || null,
        work.notes || null,
        typeof work.self_rating === 'number' ? work.self_rating : null,
        work.completed_at || null,
        work.content || null,
        serializePracticeChecklist(work.checklist)
      ]
    );
    await platformAdapter.persist();
    return id;
  },
  async updatePracticeWork(
    id: string,
    fields: Partial<Omit<PracticeWork, 'id' | 'created_at'>>
  ): Promise<void> {
    const db = platformAdapter.getDatabase();
    // Validate the patch before any write.
    assertPracticeWorkPatchValid(db, id, fields);
    const allowed = [
      'title', 'description', 'resource_id', 'lesson_id', 'concept_id',
      'kind', 'status', 'artifact_url', 'notes', 'self_rating', 'completed_at',
      'content', 'checklist'
    ] as const;

    const assignments: string[] = [];
    const values: any[] = [];
    for (const key of allowed) {
      if (key in fields) {
        assignments.push(`${key} = ?`);
        const value = (fields as any)[key];
        if (key === 'checklist') {
          // The checklist is persisted as JSON; empty or absent -> NULL.
          values.push(serializePracticeChecklist(Array.isArray(value) ? value : null));
        } else if (
          (key === 'resource_id' || key === 'lesson_id' || key === 'concept_id') &&
          value === ''
        ) {
          // An empty anchor is "no anchor", like in add.
          values.push(null);
        } else {
          values.push(value === undefined ? null : value);
        }
      }
    }
    if (assignments.length === 0) return;

    // Deterministic transition: marking DONE stamps `completed_at` unless provided.
    if (fields.status === 'DONE' && !('completed_at' in fields)) {
      assignments.push('completed_at = COALESCE(completed_at, datetime(\'now\'))');
    } else if (fields.status && fields.status !== 'DONE') {
      assignments.push('completed_at = NULL');
    }

    assignments.push('updated_at = CURRENT_TIMESTAMP');
    values.push(id);
    db.run(`UPDATE practice_work SET ${assignments.join(', ')} WHERE id = ?`, values);
    await platformAdapter.persist();
  },
  async deletePracticeWork(id: string): Promise<boolean> {
    const db = platformAdapter.getDatabase();
    const existing = db.exec('SELECT id FROM practice_work WHERE id = ?', [id]);
    if (!existing.length || !existing[0].values.length) return false;
    db.run('DELETE FROM practice_work WHERE id = ?', [id]);
    await platformAdapter.persist();
    return true;
  },
  async getPracticeWorkStats(): Promise<{
    total: number;
    done: number;
    inProgress: number;
    planned: number;
    completionPercent: number;
  }> {
    const items = await this.getAllPracticeWork();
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
  },
};
