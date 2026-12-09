import { platformAdapter } from '../../platform/index.ts';
import { translateKey } from '../../i18n/dictionaries.ts';
import { daoLang } from '../daoLanguage.ts';
import { mapNoteRow } from './sqlRows.ts';
import { graphDao } from './graph.ts';
import type { Note } from '../../types/models.ts';

// Contrato (espejo del backend): una nota puede ser STANDALONE (resource_id/lesson_id
// NULL en SQL, undefined en el objeto mapeado). Nunca se crean recursos placeholder, y
// borrar el recurso o la lección la DESVINCULA, no la destruye. title es contrato, no
// adorno: NOT NULL en el esquema, derivado del contenido cuando el llamante no da ninguno.
export const TITLE_MAX_LENGTH = 255;

// Equivalente byte a byte a derive_note_title del backend: navegador y API deben titular
// igual la misma nota; cambiar aquí es cambiar allí.
export function deriveNoteTitle(content: string | null | undefined, fallback: string): string {
  for (const line of (content ?? '').split(/\r?\n/)) {
    const stripped = line.trim();
    if (stripped) return stripped.slice(0, TITLE_MAX_LENGTH);
  }
  return fallback;
}

export const noteDao = {
  async updateNote(id: string, fields: { title?: string; content?: string; tags?: string; resource_id?: string | null; lesson_id?: string | null }): Promise<void> {
    const db = platformAdapter.getDatabase();
    let titleParam: string | null = null;
    if (fields.title !== undefined) {
      // Un título en blanco no se puede almacenar (NOT NULL; la API responde 422): derivarlo
      // del contenido enviado. Sin contenido tampoco, null deja el título guardado intacto.
      const trimmed = fields.title.trim().slice(0, TITLE_MAX_LENGTH);
      titleParam =
        trimmed ||
        (fields.content === undefined
          ? null
          : deriveNoteTitle(fields.content, translateKey(daoLang(), 'dao.note.defaultTitle')));
    }
    db.run(
      `UPDATE note SET title = COALESCE(?, title), content = COALESCE(?, content), tags = COALESCE(?, tags),
         resource_id = CASE WHEN ? = 1 THEN ? ELSE resource_id END,
         lesson_id = CASE WHEN ? = 1 THEN ? ELSE lesson_id END,
         updated_at = datetime('now')
       WHERE id = ?`,
      [
        titleParam,
        fields.content ?? null,
        fields.tags ?? null,
        fields.resource_id !== undefined ? 1 : 0,
        fields.resource_id ?? null,
        fields.lesson_id !== undefined ? 1 : 0,
        fields.lesson_id ?? null,
        id
      ]
    );
    await platformAdapter.persist();
  },
  // Era un nodo del grafo: podar aquí sus conexiones explícitas o quedarían colgando
  // hasta el próximo montaje del grafo.
  async deleteNote(id: string): Promise<boolean> {
    const db = platformAdapter.getDatabase();
    db.run('DELETE FROM note WHERE id = ?', [id]);
    await graphDao.pruneDanglingConnections();
    await platformAdapter.persist();
    return true;
  },
  // Con lección dada, ámbito estricto a esa lección: el antiguo OR devolvía notas de
  // OTRAS lecciones del mismo curso que comparten resource_id.
  async getNotesForResource(resourceId: string, lessonId?: string): Promise<Note[]> {
    const db = platformAdapter.getDatabase();
    const res = lessonId
      ? db.exec('SELECT id, resource_id, lesson_id, title, content, tags, created_at, updated_at FROM note WHERE lesson_id = ? ORDER BY updated_at DESC', [lessonId])
      : db.exec('SELECT id, resource_id, lesson_id, title, content, tags, created_at, updated_at FROM note WHERE resource_id = ? ORDER BY updated_at DESC', [resourceId]);
    if (!res.length) return [];
    return res[0].values.map(mapNoteRow);
  },
  async getNotesForLesson(lessonId: string): Promise<Note[]> {
    const db = platformAdapter.getDatabase();
    const res = db.exec(
      'SELECT id, resource_id, lesson_id, title, content, tags, created_at, updated_at FROM note WHERE lesson_id = ? ORDER BY updated_at DESC',
      [lessonId]
    );
    if (!res.length) return [];
    return res[0].values.map(mapNoteRow);
  },
  async getNotes(): Promise<Note[]> {
    const db = platformAdapter.getDatabase();
    const res = db.exec('SELECT id, resource_id, lesson_id, title, content, tags, created_at, updated_at FROM note ORDER BY updated_at DESC');
    if (!res.length) return [];
    return res[0].values.map(mapNoteRow);
  },
  async addNote(note: Partial<Note>): Promise<void> {
    const db = platformAdapter.getDatabase();
    // Sufijo aleatorio: dos notas nacidas en el mismo milisegundo no deben colisionar en la PK.
    const id = 'note-' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    const content = note.content || '';
    const title =
      note.title?.trim().slice(0, TITLE_MAX_LENGTH) ||
      deriveNoteTitle(content, translateKey(daoLang(), 'dao.note.defaultTitle'));
    const tags = note.tags || '';
    const resourceId = note.resource_id || null;
    const lessonId = note.lesson_id || null;

    db.run(
      `INSERT INTO note (id, resource_id, lesson_id, title, content, tags)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, resourceId, lessonId, title, content, tags]
    );
    await platformAdapter.persist();
  },
  async getNoteById(id: string): Promise<Note | null> {
    const db = platformAdapter.getDatabase();
    const res = db.exec('SELECT id, resource_id, lesson_id, title, content, tags, created_at, updated_at FROM note WHERE id = ?', [id]);
    if (!res.length || !res[0].values.length) return null;
    return mapNoteRow(res[0].values[0]);
  },
};
