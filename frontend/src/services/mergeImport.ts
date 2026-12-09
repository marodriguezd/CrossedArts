/**
 * Merge import for JSON backups (add-only / merge).
 *
 * A backup restore REPLACES the whole local database. A merge import UNIONS
 * it with the local database instead: rows that do not exist yet are
 * inserted, rows that are identical are skipped, and rows whose id already
 * exists locally with different content are CONFLICTS. Local content always
 * wins a conflict: nothing the user already has is ever overwritten
 * silently, exactly like course packages (`coursePackage.ts`).
 *
 * The logic lives here, outside React and SQLite, so it can be tested
 * separately. It never writes anything: `planMergeBackup` only computes a
 * plan from two plain dumps (incoming backup, local database). The write
 * side lives in `db/exportImport.ts` (`importJsonBackupMerge`), which
 * validates first and applies the plan in a single transaction.
 *
 * Only four tables carry `updated_at` (learning_resource, note,
 * practice_work, learning_goal), so there is no generic last-write-wins by
 * timestamp. Comparison is by CONTENT SIGNATURE (FNV-1a, reused from
 * coursePackage.ts), with progress-like fields deliberately excluded so a
 * difference in progress alone is never a conflict:
 *  - learning_resource: `status` and `source_path` (device-local) excluded.
 *  - course: `completed_lessons` excluded (derived progress).
 *  - book: `current_page` / `reading_percentage` excluded (progress).
 *  - lesson: `is_completed` excluded (progress).
 *  - practice_work: `status` excluded (learner progress, as in packages).
 *  - flashcard: SM-2 state is handled separately, never by signature.
 *  - every table: `created_at` / `updated_at` excluded (timestamps are not
 *    content; a re-export of the same row must compare identical).
 *
 * Embeddings are NEVER merged: the vector cache is derived data. A merge
 * discards the incoming embeddings section and the index is rebuilt on the
 * next indexing pass.
 */

import { contentSignature } from './coursePackage.ts';
import { normalizeConceptName } from './conceptName.ts';
import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';

export type MergeMode = 'add-only' | 'merge';

/** UI-level import mode: the two merge modes plus the previous replace-all. */
export type MergeImportMode = MergeMode | 'replace';

export type MergeRow = Record<string, unknown>;

/** A full JSON backup dump: table name -> rows. `__meta` / `embeddings` ignored. */
export type MergeBackupData = Record<string, MergeRow[]>;

/**
 * Tables in foreign-key-safe insertion order. The SET must always match
 * `getDatabaseTables()` in `db/exportImport.ts` (enforced by a test); only
 * the order differs here so parents are inserted before their children.
 */
export const MERGE_TABLE_ORDER: readonly string[] = [
  'learning_resource',
  'course',
  'book',
  'module',
  'lesson',
  'concept',
  'media_asset',
  'note',
  'flashcard',
  'practice_work',
  'learning_goal',
  'learning_session',
  'knowledge_connection'
] as const;

export interface MergeConflict {
  table: string;
  id: string;
  label: string;
  /** Why the row conflicts. `name-taken` / `triple-taken` are the unique-key cases. */
  reason: 'content-differs' | 'name-taken' | 'triple-taken';
  /** Id of the duplicate created for this row, when copy-on-conflict applied. */
  copiedTo?: string;
}

export interface MergeOrphan {
  table: string;
  id: string;
  label: string;
  /** Id of the parent that is missing from both the local DB and the backup. */
  missingParent: string;
}

export interface MergeCopy {
  table: string;
  fromId: string;
  toId: string;
  label: string;
  /** Full row to insert, with id (and remapped anchors) already applied. */
  row: MergeRow;
}

export interface MergeTablePlan {
  table: string;
  /** Rows present in the incoming backup for this table. */
  incoming: number;
  /** Ids that will be inserted as new rows. */
  toCreate: string[];
  /** Ids already present locally with identical content. */
  identical: string[];
  /** Rows that already exist locally with different content (local wins). */
  conflicts: MergeConflict[];
  /** Rows skipped because a required parent exists nowhere. */
  orphans: MergeOrphan[];
  /** Flashcard ids whose SM-2 state will be advanced (merge mode only). */
  updated: string[];
  /** Copies created for conflicts (merge mode + copyConflicts only). */
  copies: MergeCopy[];
}

export interface MergePlan {
  mode: MergeMode;
  copyConflicts: boolean;
  tables: MergeTablePlan[];
  totalNew: number;
  totalIdentical: number;
  totalConflicts: number;
  totalOrphans: number;
  totalUpdated: number;
  totalCopies: number;
  hasConflicts: boolean;
  hasOrphans: boolean;
  /** True when the backup holds nothing the local DB does not already have. */
  isEmpty: boolean;
}

export interface MergePlanOptions {
  mode?: MergeMode;
  /** Duplicate conflicting rows as new rows (merge mode only). Default false. */
  copyConflicts?: boolean;
}

/** Compact, serializable preview for the Settings UI. */
export interface MergePreviewTable {
  table: string;
  incoming: number;
  toCreate: number;
  identical: number;
  conflicts: number;
  orphans: number;
  updated: number;
  copies: number;
}

export interface MergePreview {
  fileName: string;
  mode: MergeImportMode;
  copyConflicts: boolean;
  tables: MergePreviewTable[];
  totalNew: number;
  totalIdentical: number;
  totalConflicts: number;
  totalOrphans: number;
  totalUpdated: number;
  totalCopies: number;
  /**
   * Tables that a 'replace' restore would EMPTY because the backup does not
   * carry them, restricted to tables that currently hold rows (audit I2:
   * replace is total, so the preview must name what it will delete before
   * the user confirms). Empty for the additive modes.
   */
  replaceClearsTables: string[];
}

export function toMergePreview(
  plan: MergePlan,
  fileName: string,
  mode: MergeImportMode = plan.mode,
  replaceClearsTables: string[] = []
): MergePreview {
  return {
    fileName,
    mode,
    copyConflicts: plan.copyConflicts,
    tables: plan.tables
      .filter((entry) => entry.incoming > 0)
      .map((entry) => ({
        table: entry.table,
        incoming: entry.incoming,
        toCreate: entry.toCreate.length,
        identical: entry.identical.length,
        conflicts: entry.conflicts.length,
        orphans: entry.orphans.length,
        updated: entry.updated.length,
        copies: entry.copies.length
      })),
    totalNew: plan.totalNew,
    totalIdentical: plan.totalIdentical,
    totalConflicts: plan.totalConflicts,
    totalOrphans: plan.totalOrphans,
    totalUpdated: plan.totalUpdated,
    totalCopies: plan.totalCopies,
    replaceClearsTables
  };
}

function asString(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

function asNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Parse a datetime loosely; unparseable / absent counts as the epoch. */
function asTime(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Readable label for a row in a plan / conflict list (data, never UI copy). */
export function mergeRowLabel(table: string, row: MergeRow): string {
  const title = row.title ?? row.name;
  if (typeof title === 'string' && title.trim()) return title.trim();
  return `${table}:${asString(row.id)}`;
}

/**
 * Content signature of a row, or null for tables compared by other rules.
 *
 * `learning_session` has no signature: sessions are history and are only
 * ever unioned by id, never compared or updated.
 */
/** Coerce a row value to a signature part: strings/numbers pass through. */
function sigPart(value: unknown): string | number | null | undefined {
  if (typeof value === 'string' || typeof value === 'number') return value;
  if (value === null || value === undefined) return null;
  return String(value);
}

export function mergeRowSignature(table: string, row: MergeRow): string | null {
  const p = sigPart;
  switch (table) {
    case 'learning_resource':
      return contentSignature([
        p(row.title), p(row.description), p(row.cover_path), p(row.category), p(row.type)
      ]);
    case 'course':
      return contentSignature([
        p(row.instructor), p(row.difficulty), p(row.total_duration_minutes), p(row.total_lessons)
      ]);
    case 'book':
      return contentSignature([p(row.author), p(row.isbn), p(row.page_count)]);
    case 'module':
      return contentSignature([p(row.course_id), p(row.title), p(row.order_index)]);
    case 'lesson':
      return contentSignature([
        p(row.module_id), p(row.title), p(row.content), p(row.order_index),
        p(row.duration_minutes), p(row.lesson_type), p(row.media_url)
      ]);
    case 'note':
      return contentSignature([
        p(row.resource_id), p(row.lesson_id), p(row.title), p(row.content), p(row.tags)
      ]);
    case 'flashcard':
      return contentSignature([
        p(row.resource_id), p(row.lesson_id), p(row.front), p(row.back), p(row.card_type), p(row.extra_data)
      ]);
    case 'media_asset': {
      // `data` can be megabytes of encoded media: hash a sample, not the
      // whole payload. This is a comparison heuristic, not an identifier.
      const data = typeof row.data === 'string' ? row.data : '';
      const head = data.slice(0, 64);
      const tail = data.length > 64 ? data.slice(-64) : '';
      return contentSignature([p(row.mime_type), data.length, head, tail]);
    }
    case 'concept':
      // The name is compared case- and whitespace-insensitively (audit
      // point 12, graph block 1): `react` against a local `React` with the
      // same description is the same concept, not a conflict. The stored
      // name is never rewritten; only the comparison is normalized.
      return contentSignature([normalizeConceptName(p(row.name)), p(row.description)]);
    case 'knowledge_connection':
      return contentSignature([
        p(row.source_id), p(row.target_id), p(row.connection_type), p(row.weight)
      ]);
    case 'practice_work':
      return contentSignature([
        p(row.title), p(row.description), p(row.resource_id), p(row.lesson_id), p(row.concept_id),
        p(row.kind), p(row.notes), p(row.self_rating), p(row.completed_at), p(row.content), p(row.checklist)
      ]);
    case 'learning_goal':
      return contentSignature([
        p(row.title), p(row.description), p(row.kind), p(row.resource_id),
        p(row.target_value), p(row.target_date), p(row.status), p(row.completed_at)
      ]);
    default:
      return null;
  }
}

/**
 * Is the incoming flashcard SM-2 state strictly more advanced than local?
 *
 * Later `last_reviewed` wins; ties break on higher `repetition_count`, then
 * on a later `due_date`. Advancing never regresses: an older incoming state
 * is never applied.
 */
export function isFlashcardMoreAdvanced(incoming: MergeRow, local: MergeRow): boolean {
  const incomingReviewed = asTime(incoming.last_reviewed);
  const localReviewed = asTime(local.last_reviewed);
  if (incomingReviewed !== localReviewed) return incomingReviewed > localReviewed;
  const incomingRep = asNumber(incoming.repetition_count);
  const localRep = asNumber(local.repetition_count);
  if (incomingRep !== localRep) return incomingRep > localRep;
  return asTime(incoming.due_date) > asTime(local.due_date);
}

export interface AdvancedFlashcardFields {
  repetition_count: number;
  interval_days: number;
  ease_factor: number;
  due_date: string | null;
  last_reviewed: string | null;
}

/** SM-2 fields copied from the more advanced flashcard, ease clamped to >= 1.30. */
export function advancedFlashcardFields(incoming: MergeRow): AdvancedFlashcardFields {
  const ease = asNumber(incoming.ease_factor);
  const asText = (value: unknown): string | null =>
    value === null || value === undefined ? null : String(value);
  return {
    repetition_count: asNumber(incoming.repetition_count),
    interval_days: asNumber(incoming.interval_days),
    ease_factor: ease < 1.3 ? 1.3 : ease,
    due_date: asText(incoming.due_date),
    last_reviewed: asText(incoming.last_reviewed)
  };
}

function copyIdFor(id: string, signature: string | null): string {
  return `${id}--merge-${(signature ?? '00000000').slice(0, 8)}`;
}

interface LocalIndex {
  byId: Map<string, Map<string, MergeRow>>;
  conceptByName: Map<string, MergeRow>;
  connectionByTriple: Map<string, MergeRow>;
}

function buildLocalIndex(local: MergeBackupData): LocalIndex {
  const byId = new Map<string, Map<string, MergeRow>>();
  const conceptByName = new Map<string, MergeRow>();
  const connectionByTriple = new Map<string, MergeRow>();
  for (const table of MERGE_TABLE_ORDER) {
    const rows = local[table] ?? [];
    const tableIndex = new Map<string, MergeRow>();
    for (const row of rows) {
      const id = asString(row.id);
      if (!id) continue;
      tableIndex.set(id, row);
    }
    byId.set(table, tableIndex);
  }
  for (const row of local.concept ?? []) {
    // Keyed by NORMALIZED name (trim + casefold): a local `React` must
    // match an incoming `react` / `  React  `. First row wins when the
    // local dump itself holds two names that fold together (BINARY allowed
    // both); the winner is deterministic in dump order.
    const name = normalizeConceptName(asString(row.name));
    if (name && !conceptByName.has(name)) conceptByName.set(name, row);
  }
  for (const row of local.knowledge_connection ?? []) {
    const key = `${asString(row.source_id)}|${asString(row.target_id)}|${asString(row.connection_type)}`;
    connectionByTriple.set(key, row);
  }
  return { byId, conceptByName, connectionByTriple };
}

function connectionTripleKey(row: MergeRow): string {
  return `${asString(row.source_id)}|${asString(row.target_id)}|${asString(row.connection_type)}`;
}

/**
 * Plans a merge of an incoming JSON backup into the local database dump.
 *
 * Pure and side-effect free: it reads `incoming` and `local` and returns
 * the plan, writing nothing. `local` is a dump in the same shape as
 * `generateJsonBackup()` (table name -> rows).
 */
export function planMergeBackup(
  incoming: MergeBackupData,
  local: MergeBackupData,
  options: MergePlanOptions = {}
): MergePlan {
  const mode: MergeMode = options.mode ?? 'add-only';
  const copyConflicts = options.copyConflicts === true && mode === 'merge';
  const index = buildLocalIndex(local);

  const incomingByTable = new Map<string, MergeRow[]>();
  for (const table of MERGE_TABLE_ORDER) {
    incomingByTable.set(table, incoming[table] ?? []);
  }
  const incomingIds = new Map<string, Set<string>>();
  for (const table of MERGE_TABLE_ORDER) {
    incomingIds.set(
      table,
      new Set((incomingByTable.get(table) ?? []).map((row) => asString(row.id)).filter(Boolean))
    );
  }

  // Ids classified as orphans, per table, filled in FK order during pass 1.
  // A parent counts as present when it exists locally OR arrives in the
  // backup as a row that is itself NOT orphaned (even as an identical or
  // conflicting row: the local copy stands). Without the transitive check a
  // module of an orphaned course would be classified as insertable and the
  // final foreign_key_check would abort the whole merge.
  const orphanedIds = new Map<string, Set<string>>();
  for (const table of MERGE_TABLE_ORDER) orphanedIds.set(table, new Set());
  const parentPresent = (table: string, id: unknown): boolean => {
    const key = asString(id);
    if (!key) return false;
    if (index.byId.get(table)?.has(key) ?? false) return true;
    if (!(incomingIds.get(table)?.has(key) ?? false)) return false;
    return !(orphanedIds.get(table)?.has(key) ?? false);
  };
  const nullableParentPresent = (table: string, id: unknown): boolean =>
    id === null || id === undefined || id === '' || parentPresent(table, id);

  const tables: MergeTablePlan[] = [];

  // Copy remapping built in the copy pass: `table:id` -> new id.
  const copyMap = new Map<string, string>();
  const copyRows: Map<string, MergeCopy[]> = new Map();
  for (const table of MERGE_TABLE_ORDER) copyRows.set(table, []);

  const planFor = (table: string): MergeTablePlan => {
    const entry: MergeTablePlan = {
      table,
      incoming: (incomingByTable.get(table) ?? []).length,
      toCreate: [],
      identical: [],
      conflicts: [],
      orphans: [],
      updated: [],
      copies: []
    };
    tables.push(entry);
    return entry;
  };

  const orphanOf = (
    entry: MergeTablePlan,
    row: MergeRow,
    missingParent: string
  ): void => {
    entry.orphans.push({
      table: entry.table,
      id: asString(row.id),
      label: mergeRowLabel(entry.table, row),
      missingParent
    });
    orphanedIds.get(entry.table)?.add(asString(row.id));
  };

  // -- Pass 1: classify every incoming row, in FK order. -------------------
  for (const table of MERGE_TABLE_ORDER) {
    const entry = planFor(table);
    const localTable = index.byId.get(table) ?? new Map<string, MergeRow>();
    for (const row of incomingByTable.get(table) ?? []) {
      const id = asString(row.id);
      if (!id) continue;

      // Orphan check first: a child whose parent exists nowhere can never
      // be inserted, whatever its disposition would otherwise be.
      let missingParent: string | null = null;
      if (table === 'course' || table === 'book') {
        if (!parentPresent('learning_resource', id)) missingParent = asString(id);
      } else if (table === 'module') {
        if (!parentPresent('course', row.course_id)) missingParent = asString(row.course_id);
      } else if (table === 'lesson') {
        if (!parentPresent('module', row.module_id)) missingParent = asString(row.module_id);
      } else if (table === 'note') {
        if (!nullableParentPresent('learning_resource', row.resource_id)) {
          missingParent = asString(row.resource_id);
        } else if (!nullableParentPresent('lesson', row.lesson_id)) {
          missingParent = asString(row.lesson_id);
        }
      } else if (table === 'flashcard') {
        // resource_id is NULLABLE in the schema (like note / practice_work):
        // a lesson-scoped or standalone flashcard is valid, only a
        // non-null resource that exists nowhere is an orphan.
        if (!nullableParentPresent('learning_resource', row.resource_id)) {
          missingParent = asString(row.resource_id);
        } else if (!nullableParentPresent('lesson', row.lesson_id)) {
          missingParent = asString(row.lesson_id);
        }
      } else if (table === 'practice_work') {
        if (!nullableParentPresent('learning_resource', row.resource_id)) {
          missingParent = asString(row.resource_id);
        } else if (!nullableParentPresent('lesson', row.lesson_id)) {
          missingParent = asString(row.lesson_id);
        } else if (!nullableParentPresent('concept', row.concept_id)) {
          missingParent = asString(row.concept_id);
        }
      } else if (table === 'learning_goal') {
        if (!nullableParentPresent('learning_resource', row.resource_id)) {
          missingParent = asString(row.resource_id);
        }
      } else if (table === 'learning_session') {
        if (!nullableParentPresent('learning_resource', row.resource_id)) {
          missingParent = asString(row.resource_id);
        } else if (!nullableParentPresent('lesson', row.lesson_id)) {
          missingParent = asString(row.lesson_id);
        }
      }
      if (missingParent !== null) {
        orphanOf(entry, row, missingParent);
        continue;
      }

      // Concept is keyed by UNIQUE name as well as by id. The same name
      // with the same content under another id is the same concept, not a
      // conflict: inserting it would violate the UNIQUE constraint.
      if (table === 'concept') {
        const byName = index.conceptByName.get(normalizeConceptName(asString(row.name)));
        if (byName && asString(byName.id) !== id) {
          if (mergeRowSignature(table, row) === mergeRowSignature(table, byName)) {
            entry.identical.push(id);
          } else {
            entry.conflicts.push({
              table,
              id,
              label: mergeRowLabel(table, row),
              reason: 'name-taken'
            });
          }
          continue;
        }
      }
      // Knowledge connections are keyed by their triple as well as by id.
      // The same triple with the same weight under another id is the same
      // connection, not a conflict.
      if (table === 'knowledge_connection') {
        const byTriple = index.connectionByTriple.get(connectionTripleKey(row));
        if (byTriple && asString(byTriple.id) !== id) {
          if (mergeRowSignature(table, row) === mergeRowSignature(table, byTriple)) {
            entry.identical.push(id);
          } else {
            entry.conflicts.push({
              table,
              id,
              label: mergeRowLabel(table, row),
              reason: 'triple-taken'
            });
          }
          continue;
        }
      }

      const localRow = localTable.get(id);
      if (!localRow) {
        entry.toCreate.push(id);
        continue;
      }

      // Sessions are history: union by id only, never compared or updated.
      if (table === 'learning_session') {
        entry.identical.push(id);
        continue;
      }

      const incomingSig = mergeRowSignature(table, row);
      const localSig = mergeRowSignature(table, localRow);
      if (incomingSig !== null && incomingSig === localSig) {
        if (table === 'flashcard' && mode === 'merge' && isFlashcardMoreAdvanced(row, localRow)) {
          entry.updated.push(id);
        } else {
          entry.identical.push(id);
        }
        continue;
      }
      // Same content signature but different SM-2 state is handled above;
      // a different signature is a genuine content conflict. Local wins.
      entry.conflicts.push({
        table,
        id,
        label: mergeRowLabel(table, row),
        reason: 'content-differs'
      });
    }
  }

  // -- Pass 2: copies for conflicts (merge mode + copyConflicts only). ------
  // A copy gets a deterministic id from the incoming row's signature, so
  // merging the same backup twice creates the same copy id and the second
  // merge skips it: the operation stays idempotent.
  if (copyConflicts) {
    const tablePlan = new Map(tables.map((entry) => [entry.table, entry]));
    const incomingRowById = (table: string, id: string): MergeRow | undefined =>
      (incomingByTable.get(table) ?? []).find((row) => asString(row.id) === id);

    // Remap an anchor to its copied parent, looking only in the table the
    // anchor actually references: ids can coincide across tables.
    const remapAnchor = (table: string, value: unknown): unknown => {
      const key = asString(value);
      if (!key) return value;
      return copyMap.get(`${table}:${key}`) ?? value;
    };
    const anchorUsable = (table: string, value: unknown): boolean =>
      value === null || value === undefined || value === '' || parentPresent(table, value);
    // An anchor remapped to a copied parent is usable: the copy row is
    // inserted in the same merge, in FK order, before the row that points
    // at it. `parentPresent` alone cannot see copy ids (they exist neither
    // locally nor in the incoming backup), so without this check a
    // conflicting flashcard whose resource was deep-copied would be
    // dropped instead of attached to the copied resource.
    const isCopyTarget = (table: string, value: unknown): boolean => {
      const key = asString(value);
      if (!key) return false;
      for (const [mapKey, mapValue] of copyMap) {
        if (mapKey.startsWith(`${table}:`) && mapValue === key) return true;
      }
      return false;
    };

    const addCopy = (table: string, row: MergeRow, remapped: MergeRow): MergeCopy | null => {
      const toId = asString(remapped.id);
      if (!toId) return null;
      if ((index.byId.get(table)?.has(toId) ?? false) || (incomingIds.get(table)?.has(toId) ?? false)) {
        return null;
      }
      const copy: MergeCopy = {
        table,
        fromId: asString(row.id),
        toId,
        label: mergeRowLabel(table, row),
        row: remapped
      };
      copyRows.get(table)?.push(copy);
      copyMap.set(`${table}:${asString(row.id)}`, toId);
      return copy;
    };

    const copySingleRow = (table: string, row: MergeRow): void => {
      const signature = mergeRowSignature(table, row);
      const toId = copyIdFor(asString(row.id), signature);
      const remapped: MergeRow = { ...row, id: toId };
      // Remap nullable anchors to a copied parent when one exists; drop
      // anchors that point nowhere (standalone notes / work stay valid).
      if (table === 'note' || table === 'flashcard' || table === 'practice_work' || table === 'learning_goal') {
        if ('resource_id' in remapped) {
          remapped.resource_id = remapAnchor('learning_resource', remapped.resource_id);
          if (table === 'flashcard') {
            if (
              !anchorUsable('learning_resource', remapped.resource_id) &&
              !isCopyTarget('learning_resource', remapped.resource_id)
            ) {
              return;
            }
          } else if (!anchorUsable('learning_resource', remapped.resource_id)) {
            remapped.resource_id = null;
          }
        }
        if ('lesson_id' in remapped) {
          remapped.lesson_id = remapAnchor('lesson', remapped.lesson_id);
          if (!anchorUsable('lesson', remapped.lesson_id)) remapped.lesson_id = null;
        }
        if ('concept_id' in remapped) {
          remapped.concept_id = remapAnchor('concept', remapped.concept_id);
          if (!anchorUsable('concept', remapped.concept_id)) remapped.concept_id = null;
        }
      }
      const copy = addCopy(table, row, remapped);
      if (copy) {
        const conflict = tablePlan.get(table)?.conflicts.find((item) => item.id === asString(row.id));
        if (conflict) conflict.copiedTo = toId;
      }
    };

    const copySubtree = (resourceId: string): void => {
      const resourceRow = incomingRowById('learning_resource', resourceId);
      if (!resourceRow) return;
      const resourceCopy = addCopy('learning_resource', resourceRow, {
        ...resourceRow,
        id: copyIdFor(resourceId, mergeRowSignature('learning_resource', resourceRow))
      });
      if (!resourceCopy) return;
      const newResourceId = resourceCopy.toId;
      // The course / book row shares the resource id as its primary key.
      for (const childTable of ['course', 'book'] as const) {
        const child = incomingRowById(childTable, resourceId);
        if (child) {
          addCopy(childTable, child, { ...child, id: newResourceId });
        }
      }
      // Deep-copy every incoming module of this resource, with its lessons:
      // a copied course needs its own modules; modules cannot be shared
      // between two courses.
      for (const moduleRow of incomingByTable.get('module') ?? []) {
        if (asString(moduleRow.course_id) !== resourceId) continue;
        const moduleCopy = addCopy('module', moduleRow, {
          ...moduleRow,
          id: copyIdFor(asString(moduleRow.id), mergeRowSignature('module', moduleRow)),
          course_id: newResourceId
        });
        if (!moduleCopy) continue;
        for (const lessonRow of incomingByTable.get('lesson') ?? []) {
          if (asString(lessonRow.module_id) !== asString(moduleRow.id)) continue;
          addCopy('lesson', lessonRow, {
            ...lessonRow,
            id: copyIdFor(asString(lessonRow.id), mergeRowSignature('lesson', lessonRow)),
            module_id: moduleCopy.toId
          });
        }
      }
    };

    const copyModuleSubtree = (moduleId: string): void => {
      const moduleRow = incomingRowById('module', moduleId);
      if (!moduleRow) return;
      const moduleCopy = addCopy('module', moduleRow, {
        ...moduleRow,
        id: copyIdFor(moduleId, mergeRowSignature('module', moduleRow))
      });
      if (!moduleCopy) return;
      for (const lessonRow of incomingByTable.get('lesson') ?? []) {
        if (asString(lessonRow.module_id) !== moduleId) continue;
        addCopy('lesson', lessonRow, {
          ...lessonRow,
          id: copyIdFor(asString(lessonRow.id), mergeRowSignature('lesson', lessonRow)),
          module_id: moduleCopy.toId
        });
      }
    };

    // Resources first (deep copy), then modules, then single rows. A lesson
    // already copied as part of a resource/module subtree is not copied twice.
    for (const entry of tables) {
      if (entry.table !== 'learning_resource') continue;
      for (const conflict of entry.conflicts) {
        if (conflict.reason === 'content-differs') copySubtree(conflict.id);
      }
    }
    for (const entry of tables) {
      if (entry.table !== 'module') continue;
      for (const conflict of entry.conflicts) {
        if (conflict.reason !== 'content-differs') continue;
        if (copyMap.has(`module:${conflict.id}`)) continue;
        copyModuleSubtree(conflict.id);
      }
    }
    for (const table of ['lesson', 'note', 'flashcard', 'practice_work', 'learning_goal', 'media_asset'] as const) {
      const entry = tablePlan.get(table);
      if (!entry) continue;
      for (const conflict of entry.conflicts) {
        if (conflict.reason !== 'content-differs') continue;
        if (copyMap.has(`${table}:${conflict.id}`)) continue;
        const row = incomingRowById(table, conflict.id);
        if (row) copySingleRow(table, row);
      }
    }
    // Course / book rows ride along with a copied resource (same new id);
    // they cannot be copied on their own: their primary key IS the resource.
    for (const entry of tables) {
      entry.copies = copyRows.get(entry.table) ?? [];
    }
  }

  let totalNew = 0;
  let totalIdentical = 0;
  let totalConflicts = 0;
  let totalOrphans = 0;
  let totalUpdated = 0;
  let totalCopies = 0;
  for (const entry of tables) {
    totalNew += entry.toCreate.length;
    totalIdentical += entry.identical.length;
    totalConflicts += entry.conflicts.length;
    totalOrphans += entry.orphans.length;
    totalUpdated += entry.updated.length;
    totalCopies += entry.copies.length;
  }

  return {
    mode,
    copyConflicts,
    tables,
    totalNew,
    totalIdentical,
    totalConflicts,
    totalOrphans,
    totalUpdated,
    totalCopies,
    hasConflicts: totalConflicts > 0,
    hasOrphans: totalOrphans > 0,
    isEmpty: totalNew === 0 && totalUpdated === 0 && totalCopies === 0
  };
}

/** One-line summary of a plan, for the preview / result feedback. */
export function describeMergePlan(plan: MergePlan, lang: LanguageCode = 'es'): string {
  return translateKey(lang, 'merge.summary', {
    created: plan.totalNew,
    skipped: plan.totalIdentical,
    conflicts: plan.totalConflicts
  });
}

export interface MergeExecutionResult {
  created: number;
  updated: number;
  skipped: number;
  conflicts: number;
  orphans: number;
  copies: number;
  /** True when the backup carried an embeddings section (always discarded). */
  embeddingsDiscarded: boolean;
}

export function describeMergeResult(
  result: MergeExecutionResult,
  lang: LanguageCode = 'es'
): string {
  return translateKey(lang, 'merge.result', {
    created: result.created,
    updated: result.updated,
    skipped: result.skipped,
    conflicts: result.conflicts,
    copies: result.copies
  });
}
