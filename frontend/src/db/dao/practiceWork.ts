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

// Trabajo producido por el alumno: fuente de conocimiento de primera clase, no apéndice
// de un recurso. Enlaces SET NULL: reorganizar la biblioteca nunca destruye su trabajo.
// La validación vive AQUÍ, no solo en el panel: cualquier llamante recibe las mismas
// reglas y un rechazo nunca toca la base. Difiere del validador UI en dos cosas
// deliberadas: sin enlace obligatorio al crear (el esquema permite huérfanos) y con los
// enums kind/status comprobados (la UI confía en sus controles).
export class PracticeWorkValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PracticeWorkValidationError';
  }
}

function validationError(key: string, params?: Record<string, string | number>): never {
  throw new PracticeWorkValidationError(translateKey(daoLang(), key, params));
}

function badType(row: string, column: string, expected: string): never {
  validationError('backup.err.badType', { row, table: 'practice_work', column, expected });
}

type PracticeWorkAnchor = 'resource_id' | 'lesson_id' | 'concept_id';

// Un ancla no nula debe referenciar una fila real: la FK lo forzaría, pero comprobarlo
// en la DAO hace que el error nombre el ancla en vez del FOREIGN KEY constraint failed
// crudo de SQLite. Nulo, undefined y cadena vacía significan «sin ancla».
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

// Misma escala que el validador UI (y SM-2): número finito 0–5. No se exige entero: la
// regla de la UI es el rango y la columna guarda lo que la afinidad INTEGER conserve.
function assertSelfRating(value: unknown): void {
  if (value === null || value === undefined) return;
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

// Un id/done ausente se tolera (el lector sintetiza ids y pone done a false); uno
// presente debe tener el tipo correcto.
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
    if (entry.id !== undefined && entry.id !== null &&
        (typeof entry.id !== 'string' || !entry.id)) {
      validationError('practice.errChecklistFormat');
    }
    if (entry.done !== undefined && entry.done !== null && typeof entry.done !== 'boolean') {
      validationError('practice.errChecklistFormat');
    }
  }
}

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

// Valida solo los campos presentes, con las mismas reglas por campo que al crear. El
// enlace NO se revalida sobre la fila fusionada: un artefacto huérfano por el borrado
// de su padre debe seguir editable, y quitar el último ancla es el mismo estado legal
// que produce un borrado.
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
        // El checklist se persiste como JSON; vacío o ausente, como NULL.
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
          values.push(serializePracticeChecklist(Array.isArray(value) ? value : null));
        } else if (
          (key === 'resource_id' || key === 'lesson_id' || key === 'concept_id') &&
          value === ''
        ) {
          values.push(null);
        } else {
          values.push(value === undefined ? null : value);
        }
      }
    }
    if (assignments.length === 0) return;

    // Transición determinista: marcar DONE sella completed_at salvo que venga dado.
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
