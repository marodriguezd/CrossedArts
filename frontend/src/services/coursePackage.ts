/**
 * Course packages (teacher -> learner).
 *
 * A package is a JSON file carrying the learning MATERIAL of one resource:
 * the resource, its structure (modules and lessons with content), its proposed
 * practice work, and — when applicable — the course or book data. It does NOT
 * include personal data (notes, sessions, repetitions, progress): the package
 * travels from teacher to learner, never the other way round.
 *
 * Safety rules:
 *  - Importing is ADDITIVE and IDEMPOTENT: it never deletes or overwrites rows.
 *  - A package with an unknown format or version is rejected before any write.
 *
 * The logic lives here, outside React and SQLite, so it can be tested separately.
 */

import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';

export const COURSE_PACKAGE_FORMAT = 'crossedarts.course-package';
/** Format version this build can write and read. */
export const COURSE_PACKAGE_VERSION = 1;

export interface CoursePackageResource {
  id: string;
  title: string;
  description?: string | null;
  category?: string | null;
  cover_path?: string | null;
  type: string;
}

export interface CoursePackageCourse {
  instructor?: string | null;
  difficulty?: string | null;
  total_duration_minutes?: number | null;
  total_lessons?: number | null;
}

export interface CoursePackageBook {
  author?: string | null;
  isbn?: string | null;
  page_count?: number | null;
}

export interface CoursePackageModule {
  id: string;
  title: string;
  order_index: number;
}

export interface CoursePackageLesson {
  id: string;
  module_id: string;
  title: string;
  content?: string | null;
  order_index: number;
  duration_minutes: number;
  lesson_type: string;
  media_url?: string | null;
}

export interface CoursePackagePracticeWork {
  id: string;
  title: string;
  description?: string | null;
  lesson_id?: string | null;
  kind: string;
  status: string;
  notes?: string | null;
}

export interface CoursePackage {
  format: typeof COURSE_PACKAGE_FORMAT;
  version: number;
  exportedAt: string;
  resource: CoursePackageResource;
  course?: CoursePackageCourse | null;
  book?: CoursePackageBook | null;
  modules: CoursePackageModule[];
  lessons: CoursePackageLesson[];
  practiceWork: CoursePackagePracticeWork[];
}

export interface CoursePackageValidation {
  valid: boolean;
  error?: string;
  package?: CoursePackage;
}

/** Builds the package envelope from data already read out of SQLite. */
export function buildCoursePackage(input: {
  resource: CoursePackageResource;
  course?: CoursePackageCourse | null;
  book?: CoursePackageBook | null;
  modules?: CoursePackageModule[];
  lessons?: CoursePackageLesson[];
  practiceWork?: CoursePackagePracticeWork[];
  exportedAt?: string;
}): CoursePackage {
  return {
    format: COURSE_PACKAGE_FORMAT,
    version: COURSE_PACKAGE_VERSION,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    resource: input.resource,
    course: input.course ?? null,
    book: input.book ?? null,
    modules: input.modules ?? [],
    lessons: input.lessons ?? [],
    practiceWork: input.practiceWork ?? []
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasValidId(value: unknown): boolean {
  return isPlainObject(value) && typeof value.id === 'string' && value.id.length > 0;
}

/**
 * Validates a package before any write. As with backup restore, EVERYTHING is
 * checked first: importing only starts when the package is intact.
 */
export function validateCoursePackage(data: unknown, lang: LanguageCode = 'es'): CoursePackageValidation {
  if (!isPlainObject(data)) {
    return { valid: false, error: translateKey(lang, 'pkg.badFormat') };
  }

  if (data.format !== COURSE_PACKAGE_FORMAT) {
    return {
      valid: false,
      error: 'El archivo no es un paquete de curso de CrossedArts.'
    };
  }

  // The version must match EXACTLY. 0 and 1.5 are not readable older
  // versions: they are malformed packages.
  const version = data.version;
  if (
    typeof version !== 'number' ||
    !Number.isFinite(version) ||
    !Number.isInteger(version) ||
    version < COURSE_PACKAGE_VERSION
  ) {
    return { valid: false, error: translateKey(lang, 'pkg.badVersion') };
  }
  if (version > COURSE_PACKAGE_VERSION) {
    return {
      valid: false,
      error: `El paquete fue creado con una versión más moderna de CrossedArts (${version}). Actualiza la aplicación antes de importarlo.`
    };
  }

  const resource = data.resource;
  if (!hasValidId(resource) || typeof (resource as any).title !== 'string' || !(resource as any).title.trim()) {
    return { valid: false, error: translateKey(lang, 'pkg.badResource') };
  }
  if (typeof (resource as any).type !== 'string' || !(resource as any).type.trim()) {
    return { valid: false, error: 'El recurso del paquete no declara su tipo.' };
  }
  for (const field of ['description', 'category', 'cover_path']) {
    const value = (resource as any)[field];
    if (value !== undefined && value !== null && typeof value !== 'string') {
      return { valid: false, error: translateKey(lang, 'pkg.badResource') };
    }
  }

  const modules = (data.modules ?? []) as unknown[];
  const lessons = (data.lessons ?? []) as unknown[];
  const practiceWork = (data.practiceWork ?? []) as unknown[];
  for (const [name, value] of [
    ['modules', modules],
    ['lessons', lessons],
    ['practiceWork', practiceWork]
  ] as const) {
    if (!Array.isArray(value)) {
      return { valid: false, error: `El campo "${name}" del paquete debe ser una lista.` };
    }
  }

  // Ids are global: the import plan keeps one `existing` set for all four
  // tables, so an id may not repeat within a list or across lists either.
  const seenIds = new Set<string>([String((resource as any).id)]);
  const duplicateId = (id: string): string | null => {
    if (seenIds.has(id)) return id;
    seenIds.add(id);
    return null;
  };
  const badId = (list: string, index: number): string =>
    `El elemento ${index + 1} de "${list}" no tiene un id válido.`;
  const isFiniteNumber = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);
  const isOptionalFiniteNumber = (value: unknown): boolean =>
    value === undefined || value === null || isFiniteNumber(value);
  const isOptionalString = (value: unknown): boolean =>
    value === undefined || value === null || typeof value === 'string';

  for (let i = 0; i < modules.length; i += 1) {
    const module = modules[i] as any;
    if (!hasValidId(module)) {
      return { valid: false, error: badId('modules', i) };
    }
    const dup = duplicateId(String(module.id));
    if (dup) {
      return { valid: false, error: translateKey(lang, 'pkg.duplicateId', { id: dup }) };
    }
    if (
      typeof module.title !== 'string' ||
      !module.title.trim() ||
      !isOptionalFiniteNumber(module.order_index)
    ) {
      return { valid: false, error: translateKey(lang, 'pkg.badModule', { id: String(module.id) }) };
    }
  }

  // Every lesson must point at a module present in the package: a package with
  // orphan lessons would produce broken courses on import.
  const moduleIds = new Set((modules as any[]).map((m) => m.id));
  for (let i = 0; i < lessons.length; i += 1) {
    const lesson = lessons[i] as any;
    if (!hasValidId(lesson)) {
      return { valid: false, error: badId('lessons', i) };
    }
    const dup = duplicateId(String(lesson.id));
    if (dup) {
      return { valid: false, error: translateKey(lang, 'pkg.duplicateId', { id: dup }) };
    }
    if (typeof lesson.module_id !== 'string' || !moduleIds.has(lesson.module_id)) {
      return {
        valid: false,
        error: `La lección "${lesson.id}" apunta a un módulo que no está en el paquete.`
      };
    }
    // Required lesson fields: title is NOT NULL in the schema, and a bad
    // duration or type would only fail halfway through the import.
    if (
      typeof lesson.title !== 'string' ||
      !lesson.title.trim() ||
      !isOptionalFiniteNumber(lesson.order_index) ||
      (lesson.duration_minutes !== undefined &&
        lesson.duration_minutes !== null &&
        (!isFiniteNumber(lesson.duration_minutes) || lesson.duration_minutes < 0)) ||
      (lesson.lesson_type !== undefined &&
        lesson.lesson_type !== null &&
        (typeof lesson.lesson_type !== 'string' || !lesson.lesson_type.trim())) ||
      !isOptionalString(lesson.content) ||
      !isOptionalString(lesson.media_url)
    ) {
      return { valid: false, error: translateKey(lang, 'pkg.badLesson', { id: String(lesson.id) }) };
    }
  }

  const lessonIds = new Set((lessons as any[]).map((l) => l.id));
  for (let i = 0; i < practiceWork.length; i += 1) {
    const work = practiceWork[i] as any;
    if (!hasValidId(work)) {
      return { valid: false, error: badId('practiceWork', i) };
    }
    const dup = duplicateId(String(work.id));
    if (dup) {
      return { valid: false, error: translateKey(lang, 'pkg.duplicateId', { id: dup }) };
    }
    const lessonId = work.lesson_id ?? null;
    if (
      typeof work.title !== 'string' ||
      !work.title.trim() ||
      (work.kind !== undefined &&
        work.kind !== null &&
        (typeof work.kind !== 'string' || !work.kind.trim())) ||
      (work.status !== undefined &&
        work.status !== null &&
        (typeof work.status !== 'string' || !work.status.trim())) ||
      !isOptionalString(work.description) ||
      !isOptionalString(work.notes) ||
      // A practice item is anchored to a lesson of the package: the package is
      // self-contained, so a lesson_id outside it names a lesson that does
      // not exist for this import.
      (lessonId !== null && (typeof lessonId !== 'string' || !lessonIds.has(lessonId)))
    ) {
      return { valid: false, error: translateKey(lang, 'pkg.badPracticeWork', { id: String(work.id) }) };
    }
  }

  // The optional course/book sections, when present, must be objects with
  // sane fields. A resource is either a course or a book, never both.
  const course = data.course ?? null;
  const book = data.book ?? null;
  if (course !== null && book !== null) {
    return { valid: false, error: translateKey(lang, 'pkg.badCourseBook') };
  }
  for (const section of [course, book]) {
    if (section === null) continue;
    if (!isPlainObject(section)) {
      return { valid: false, error: translateKey(lang, 'pkg.badCourseBook') };
    }
  }
  if (isPlainObject(course)) {
    if (
      !isOptionalString(course.instructor) ||
      !isOptionalString(course.difficulty) ||
      (course.total_duration_minutes !== undefined &&
        course.total_duration_minutes !== null &&
        (!isFiniteNumber(course.total_duration_minutes) || course.total_duration_minutes < 0)) ||
      (course.total_lessons !== undefined &&
        course.total_lessons !== null &&
        (!isFiniteNumber(course.total_lessons) || course.total_lessons < 0))
    ) {
      return { valid: false, error: translateKey(lang, 'pkg.badCourseBook') };
    }
  }
  if (isPlainObject(book)) {
    if (
      !isOptionalString(book.author) ||
      !isOptionalString(book.isbn) ||
      (book.page_count !== undefined &&
        book.page_count !== null &&
        (!isFiniteNumber(book.page_count) || book.page_count < 0))
    ) {
      return { valid: false, error: translateKey(lang, 'pkg.badCourseBook') };
    }
  }

  if (data.exportedAt !== undefined && typeof data.exportedAt !== 'string') {
    return { valid: false, error: translateKey(lang, 'pkg.badFormat') };
  }

  return { valid: true, package: data as unknown as CoursePackage };
}

export interface CoursePackageImportPlan {
  /** Ids that already exist and are therefore skipped (idempotent import). */
  existing: string[];
  /** Ids that will be created. */
  toCreate: string[];
}

/**
 * Decides, without writing anything, what will be created and what is skipped.
 * Importing is idempotent: importing the same package twice duplicates nothing.
 */
export function planCoursePackageImport(
  pkg: CoursePackage,
  existingIds: ReadonlySet<string>
): CoursePackageImportPlan {
  const ids = [
    pkg.resource.id,
    ...(pkg.modules || []).map((module) => module.id),
    ...(pkg.lessons || []).map((lesson) => lesson.id),
    ...(pkg.practiceWork || []).map((work) => work.id)
  ];

  const existing: string[] = [];
  const toCreate: string[] = [];
  for (const id of ids) {
    if (existingIds.has(id)) existing.push(id);
    else toCreate.push(id);
  }
  return { existing, toCreate };
}

/**
 * Deterministic fingerprint of the content an element is compared against.
 *
 * Pure, stable function: the same data always produces the same fingerprint,
 * regardless of browser or key order. 32-bit FNV-1a is used because comparison
 * only happens within a single import (it is neither a security hash nor a
 * persistent identifier).
 */
export function contentSignature(parts: ReadonlyArray<string | number | null | undefined>): string {
  const joined = parts
    .map((part) => (part === null || part === undefined ? '' : String(part).replace(/\s+/g, ' ').trim()))
    .join('\u001f');
  let hash = 0x811c9dc5;
  for (let i = 0; i < joined.length; i += 1) {
    hash ^= joined.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export type CoursePackageConflictKind = 'resource' | 'module' | 'lesson' | 'practiceWork';

export interface CoursePackageConflict {
  id: string;
  kind: CoursePackageConflictKind;
  /** Readable label of the conflicting element. */
  label: string;
}

/** Canonical signature of a package's resource. */
export function resourceSignature(resource: CoursePackageResource): string {
  return contentSignature([resource.title, resource.description, resource.category, resource.type]);
}

/** Canonical signature of a package module. */
export function moduleSignature(module: CoursePackageModule): string {
  return contentSignature([module.title, module.order_index]);
}

/**
 * Canonical signature of a lesson. Material traveling teacher->learner does NOT
 * include `is_completed`: progress belongs to the learner and is not part of the
 * package.
 */
export function lessonSignature(lesson: CoursePackageLesson): string {
  return contentSignature([
    lesson.title,
    lesson.content,
    lesson.order_index,
    lesson.duration_minutes,
    lesson.lesson_type,
    lesson.media_url
  ]);
}

/**
 * Canonical signature of the PROPOSED practice work. `status` is deliberately
 * excluded: a work's status is the learner's personal progress, not teaching
 * material, so a work already completed locally must not be reported as a
 * conflict.
 */
export function practiceWorkSignature(work: CoursePackagePracticeWork): string {
  return contentSignature([work.title, work.description, work.lesson_id, work.kind, work.notes]);
}

/**
 * Detects package elements whose ID already exists locally but whose CONTENT
 * differs from the package's.
 *
 * Resolution rule: importing is ADDITIVE and LOCAL content ALWAYS wins. Learner
 * work is never overwritten with imported material. The function does not decide
 * what to do with the conflict: it only makes it visible, so the outcome is
 * deterministic and explainable rather than silent.
 */
export function detectCoursePackageConflicts(
  pkg: CoursePackage,
  localSignatures: ReadonlyMap<string, string>
): CoursePackageConflict[] {
  const conflicts: CoursePackageConflict[] = [];

  const check = (
    id: string,
    kind: CoursePackageConflictKind,
    label: string,
    incomingSignature: string
  ) => {
    const local = localSignatures.get(id);
    if (local !== undefined && local !== incomingSignature) {
      conflicts.push({ id, kind, label });
    }
  };

  check(pkg.resource.id, 'resource', pkg.resource.title, resourceSignature(pkg.resource));
  for (const module of pkg.modules || []) {
    check(module.id, 'module', module.title, moduleSignature(module));
  }
  for (const lesson of pkg.lessons || []) {
    check(lesson.id, 'lesson', lesson.title, lessonSignature(lesson));
  }
  for (const work of pkg.practiceWork || []) {
    check(work.id, 'practiceWork', work.title, practiceWorkSignature(work));
  }

  return conflicts;
}

/** Readable summary for the UI after importing. */
export function describeImportResult(created: number, skipped: number, lang: LanguageCode = 'es'): string {
  if (created === 0 && skipped === 0) return translateKey(lang, 'pkg.empty');
  if (created === 0) {
    return skipped === 1
      ? translateKey(lang, 'pkg.nothingNewOne')
      : translateKey(lang, 'pkg.nothingNewOther', { n: skipped });
  }
  const base = created === 1
    ? translateKey(lang, 'pkg.importedOne')
    : translateKey(lang, 'pkg.importedOther', { n: created });
  return skipped > 0 ? `${base}${translateKey(lang, 'pkg.skipped', { n: skipped })}` : base;
}

/**
 * Completes the import summary with the detected conflicts. Kept separate from
 * `describeImportResult` so its already-tested contract stays intact.
 */
export function describeConflicts(conflicts: readonly CoursePackageConflict[], lang: LanguageCode = 'es'): string {
  if (conflicts.length === 0) return '';
  const label = conflicts.length === 1
    ? translateKey(lang, 'pkg.conflictOneLabel')
    : translateKey(lang, 'pkg.conflictOtherLabel', { n: conflicts.length });
  return `${label}${translateKey(lang, 'pkg.conflictSuffix')}`;
}
