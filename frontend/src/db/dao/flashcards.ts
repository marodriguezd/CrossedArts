/**
 * Flashcards: deck queries, spaced repetition (SM-2) review persistence, CRUD operations.
 */
import { platformAdapter, type DatabaseHandle } from '../../platform/index.ts';
import type { Flashcard, FlashcardType } from '../../types/models.ts';
import { calculateSM2, type SM2Result } from '../../services/sm2.ts';
import { mapFlashcardRow } from './sqlRows.ts';
import { translateKey } from '../../i18n/dictionaries.ts';
import { daoLang } from '../daoLanguage.ts';
import { applyStudyFlashcardReviewIncrement } from './sessions.ts';
import { graphDao } from './graph.ts';

/**
 * SM-2 write without persisting.
 *
 * The single place that applies a grade to a card. Called by
 * `reviewFlashcardSM2` (own write) and by the compound review (one write for
 * card + session counter). Returns `null` when the card does not exist.
 */
export function applySm2Review(
  db: DatabaseHandle,
  id: string,
  grade: number
): SM2Result | null {
  // SM-2 grades are integers from 0 to 5. Anything else is a programming
  // error: reject it before any read or write so no schedule is computed and
  // nothing is persisted (this also covers reviewFlashcardInSession, whose
  // session counter must not advance for a rejected grade).
  if (!Number.isInteger(grade) || grade < 0 || grade > 5) {
    throw new RangeError(`SM-2 grade out of range: ${grade} (expected an integer from 0 to 5)`);
  }
  const res = db.exec(
    'SELECT repetition_count, interval_days, ease_factor FROM flashcard WHERE id = ?',
    [id]
  );
  if (!res.length || !res[0].values.length) return null;
  const [reps, interval, ease] = res[0].values[0] as [number, number, number];

  const updated = calculateSM2(
    { repetitionCount: reps, intervalDays: interval, easeFactor: ease },
    grade
  );

  db.run(
    `UPDATE flashcard 
     SET repetition_count = ?, 
         interval_days = ?, 
         ease_factor = ?, 
         due_date = datetime('now', ?),
         last_reviewed = datetime('now')
     WHERE id = ?`,
    [updated.repetitionCount, updated.intervalDays, updated.easeFactor, updated.intervalModifier, id]
  );
  return updated;
}

export const flashcardDao = {
  /**
   * Due flashcards, optionally scoped to one resource and/or one lesson.
   *
   * A lesson-scoped session must only review that lesson's cards: without the
   * `lessonId` filter a lesson session silently reviewed the whole resource.
   * Both filters are independent and optional, so existing callers that pass
   * only a resource (or nothing) keep working unchanged.
   */
  async getDueFlashcards(resourceId?: string, lessonId?: string): Promise<Flashcard[]> {
    const db = platformAdapter.getDatabase();
    const conditions = [`datetime(due_date) <= datetime('now')`];
    const params: string[] = [];
    if (resourceId) {
      conditions.push('resource_id = ?');
      params.push(resourceId);
    }
    if (lessonId) {
      conditions.push('lesson_id = ?');
      params.push(lessonId);
    }
    const res = db.exec(
      `SELECT id, resource_id, front, back, repetition_count, interval_days, ease_factor, due_date, last_reviewed, lesson_id, card_type, extra_data
      FROM flashcard WHERE ${conditions.join(' AND ')} ORDER BY datetime(due_date) ASC, id ASC`,
      params
    );
    if (!res.length) return [];
    return res[0].values.map(mapFlashcardRow);
  },
  async getFlashcards(): Promise<Flashcard[]> {
    const db = platformAdapter.getDatabase();
    const res = db.exec('SELECT id, resource_id, front, back, repetition_count, interval_days, ease_factor, due_date, last_reviewed, lesson_id, card_type, extra_data FROM flashcard');
    if (!res.length) return [];
    return res[0].values.map(mapFlashcardRow);
  },
  async reviewFlashcardSM2(id: string, grade: number): Promise<SM2Result | null> {
    const db = platformAdapter.getDatabase();
    const updated = applySm2Review(db, id, grade);
    if (!updated) return null;
    await platformAdapter.persist();
    return updated;
  },
  /**
   * Grades a card AND counts it in the study session, with ONE snapshot write.
   *
   * Previously the review center called `reviewFlashcardSM2` and then
   * `recordStudyFlashcardReview`, so every graded card exported the whole
   * database twice. Both statements are applied in memory and persisted once.
   * `sessionUpdated` reports whether the counter actually advanced (a session
   * that is no longer active is not an error).
   */
  async reviewFlashcardInSession(
    id: string,
    grade: number,
    sessionId: string | null
  ): Promise<{ result: SM2Result | null; sessionUpdated: boolean }> {
    const db = platformAdapter.getDatabase();
    const result = applySm2Review(db, id, grade);
    if (!result) return { result: null, sessionUpdated: false };

    // An inactive/absent session must not keep an otherwise valid review from
    // being persisted.
    const sessionUpdated = sessionId ? applyStudyFlashcardReviewIncrement(db, sessionId) : false;

    await platformAdapter.persist();
    return { result, sessionUpdated };
  },
  /**
   * Drops the duplicated bitmap from legacy image-occlusion cards.
   *
   * Old cards stored the data URL BOTH in `media_asset` and in
   * `flashcard.extra_data.imageUrl`, so every image was written twice. The card
   * keeps `imageId`, which the viewer resolves; `imageUrl` is only removed when
   * the referenced asset still exists, so no image is ever lost.
   *
   * @returns how many cards were cleaned (0 is the normal case: nothing to do).
   */
  async pruneDuplicateOcclusionImageUrls(): Promise<number> {
    const db = platformAdapter.getDatabase();
    const res = db.exec(
      `SELECT id, extra_data FROM flashcard
       WHERE card_type = 'image_occlusion' AND extra_data IS NOT NULL AND extra_data LIKE '%imageUrl%'`
    );
    if (!res.length || !res[0].values.length) return 0;

    const updates: Array<{ id: string; data: string }> = [];
    for (const row of res[0].values as [string, string][]) {
      const id = String(row[0]);
      const raw = String(row[1] ?? '');
      let parsed: any;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue; // JSON ajeno o corrupto: no se toca
      }
      if (!parsed || typeof parsed !== 'object') continue;
      if (typeof parsed.imageId !== 'string' || !parsed.imageId) continue;
      if (typeof parsed.imageUrl !== 'string') continue;

      const asset = db.exec('SELECT 1 FROM media_asset WHERE id = ?', [parsed.imageId]);
      if (!asset.length || !asset[0].values.length) continue;

      delete parsed.imageUrl;
      updates.push({ id, data: JSON.stringify(parsed) });
    }

    if (!updates.length) return 0;
    for (const update of updates) {
      db.run('UPDATE flashcard SET extra_data = ? WHERE id = ?', [update.data, update.id]);
    }
    await platformAdapter.persist();
    return updates.length;
  },
  async getFlashcardsForLesson(lessonId: string): Promise<Flashcard[]> {
    const db = platformAdapter.getDatabase();
    // Same column order as every other flashcard read, so ONE mapper reads them.
    const res = db.exec(
      `SELECT id, resource_id, front, back, repetition_count, interval_days, ease_factor, due_date, last_reviewed, lesson_id, card_type, extra_data
       FROM flashcard
       WHERE lesson_id = ?
       ORDER BY rowid DESC`,
      [lessonId]
    );
    if (!res.length || !res[0].values.length) return [];
    return res[0].values.map(mapFlashcardRow);
  },
  async createFlashcard(card: { resource_id?: string; lesson_id?: string; front: string; back: string; card_type?: FlashcardType; extra_data?: string | null }): Promise<{ success: boolean; id?: string; error?: string }> {
    const front = card.front.trim();
    const back = card.back.trim();
    if (!front || !back) {
      return { success: false, error: translateKey(daoLang(), 'dao.err.cardsBoth') };
    }
    const db = platformAdapter.getDatabase();
    const id = `fc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    db.run(
      `INSERT INTO flashcard (id, resource_id, lesson_id, front, back, card_type, extra_data, repetition_count, interval_days, ease_factor, due_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, 2.5, datetime('now'))`,
      [id, card.resource_id || null, card.lesson_id || null, front, back, card.card_type || 'standard', card.extra_data || null]
    );
    await platformAdapter.persist();
    return { success: true, id };
  },
  async updateFlashcard(id: string, updates: { front?: string; back?: string; card_type?: FlashcardType; extra_data?: string | null }): Promise<{ success: boolean; error?: string }> {
    const db = platformAdapter.getDatabase();
    const clauses: string[] = [];
    const params: any[] = [];
    if (updates.front !== undefined) {
      const f = updates.front.trim();
      if (!f) return { success: false, error: translateKey(daoLang(), 'dao.err.cardsFront') };
      clauses.push('front = ?');
      params.push(f);
    }
    if (updates.back !== undefined) {
      const b = updates.back.trim();
      if (!b) return { success: false, error: translateKey(daoLang(), 'dao.err.cardsBack') };
      clauses.push('back = ?');
      params.push(b);
    }
    if (updates.card_type !== undefined) {
      clauses.push('card_type = ?');
      params.push(updates.card_type);
    }
    if (updates.extra_data !== undefined) {
      clauses.push('extra_data = ?');
      params.push(updates.extra_data);
    }
    if (clauses.length === 0) return { success: true };
    params.push(id);
    db.run(`UPDATE flashcard SET ${clauses.join(', ')} WHERE id = ?`, params);
    await platformAdapter.persist();
    return { success: true };
  },
  async deleteFlashcard(id: string): Promise<{ success: boolean; error?: string }> {
    const db = platformAdapter.getDatabase();
    db.run('DELETE FROM flashcard WHERE id = ?', [id]);
    // Flashcards are not graph nodes, but a deleted card can still be an
    // endpoint of an explicit connection; prune it here so it never dangles.
    await graphDao.pruneDanglingConnections();
    await platformAdapter.persist();
    return { success: true };
  },
  async createFlashcards(cards: Array<{ resource_id?: string; lesson_id?: string; front: string; back: string; card_type?: FlashcardType; extra_data?: string | null }>): Promise<string[]> {
    if (!cards || cards.length === 0) return [];
    const db = platformAdapter.getDatabase();
    const insertedIds: string[] = [];

    for (const card of cards) {
      const id = `fc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      db.run(
        `INSERT INTO flashcard (id, resource_id, lesson_id, front, back, card_type, extra_data, repetition_count, interval_days, ease_factor, due_date)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, 2.5, datetime('now'))`,
        [id, card.resource_id || null, card.lesson_id || null, card.front, card.back, card.card_type || 'standard', card.extra_data || null]
      );
      insertedIds.push(id);
    }

    await platformAdapter.persist();
    return insertedIds;
  }
};
