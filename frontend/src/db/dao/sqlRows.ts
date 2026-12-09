
import { translateKey } from '../../i18n/dictionaries.ts';
import { daoLang } from '../daoLanguage.ts';
import { parsePracticeChecklist } from '../../services/practiceWork.ts';
import {
  resolveEffectiveStudySessionScope,
  STUDY_SESSION_SCOPES,
  type StudySessionScope
} from '../../services/sessionScope.ts';
import type {
  Book,
  Course,
  CourseDifficulty,
  Flashcard,
  FlashcardType,
  LearningSession,
  Note,
  PracticeWork,
  PracticeWorkKind,
  PracticeWorkStatus,
  ResourceFragment,
  ResourceStatus,
  StudySessionMode,
  StudySessionStatus
} from '../../types/models.ts';

type SqlValue = unknown;

// UNA sola implementación de lectura de filas para todos los módulos DAO: el mismo
// valor SQLite se convierte exactamente de una manera. strOr degrada a fallback en vez
// de lanzar (I3): varias columnas de timestamp son nullable y los imports aceptaban
// NULL explícitos, así que una fila mala rompía la lectura de toda su tabla. Solo para
// columnas que toleran «desconocido»: el contenido requerido (id, título, front, back)
// sigue lanzando vía str(), porque un NULL ahí es corrupción. El fallback vacío deja
// due_date fuera de la cola de vencidas (datetime de vacío es NULL).
export class SqlRow {
  private readonly row: readonly SqlValue[];

  constructor(row: readonly SqlValue[]) {
    this.row = row;
  }

  str(index: number): string {
    const v = this.row[index];
    if (typeof v !== 'string' && typeof v !== 'number') {
      throw new Error(translateKey(daoLang(), 'dao.err.badRow', { i: index }));
    }
    return String(v);
  }

  optionalStr(index: number): string | undefined {
    const v = this.row[index];
    return v === null || v === undefined ? undefined : this.str(index);
  }

  strOr(index: number, fallback = ''): string {
    const v = this.row[index];
    return v === null || v === undefined ? fallback : this.str(index);
  }

  num(index: number, fallback = 0): number {
    const v = this.row[index];
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  optionalNum(index: number): number | undefined {
    return this.optionalStr(index) === undefined ? undefined : this.num(index);
  }

  bool(index: number): boolean {
    return this.num(index) === 1;
  }
}

export function asNullableString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

export function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function mapPracticeWorkRow(row: readonly unknown[]): PracticeWork {
  const r = new SqlRow(row);
  return {
    id: r.str(0),
    title: r.str(1),
    description: r.optionalStr(2),
    resource_id: r.optionalStr(3),
    lesson_id: r.optionalStr(4),
    concept_id: r.optionalStr(5),
    kind: (r.optionalStr(6) as PracticeWorkKind) || 'exercise',
    status: (r.optionalStr(7) as PracticeWorkStatus) || 'PLANNED',
    artifact_url: r.optionalStr(8),
    notes: r.optionalStr(9),
    self_rating: r.optionalNum(10),
    completed_at: r.optionalStr(11),
    created_at: r.optionalStr(12),
    updated_at: r.optionalStr(13),
    content: r.optionalStr(14),
    checklist: parsePracticeChecklist(r.optionalStr(15)) ?? undefined
  };
}

// Lee por posición: el orden es el de la proyección canónica de flashcards. SM-2 no
// admite intervalo 0 y su ease tiene suelo 1.30: un cero almacenado (import legacy)
// conserva los defaults previos.
export function mapFlashcardRow(row: readonly unknown[]): Flashcard {
  const r = new SqlRow(row);
  return {
    id: r.str(0),
    resource_id: r.optionalStr(1),
    front: r.str(2),
    back: r.str(3),
    repetition_count: r.num(4),
    interval_days: r.num(5) || 1,
    ease_factor: r.num(6) || 2.5,
    due_date: r.strOr(7),
    last_reviewed: r.optionalStr(8),
    lesson_id: r.optionalStr(9),
    card_type: (r.optionalStr(10) as FlashcardType) || 'standard',
    extra_data: r.optionalStr(11)
  };
}

// category/status son nullable con default en el esquema (eso significa un NULL escrito
// por una base vieja): devolver ese default evita que course.category.toLowerCase()
// lance sobre filas legacy.
export function mapCourseRow(row: readonly unknown[]): Course {
  const r = new SqlRow(row);
  return {
    id: r.str(0),
    title: r.str(1),
    description: r.optionalStr(2),
    cover_path: r.optionalStr(3),
    category: r.optionalStr(4) ?? 'General',
    status: (r.optionalStr(5) as ResourceStatus) || 'NOT_STARTED',
    source_path: r.optionalStr(6),
    type: 'course',
    instructor: r.optionalStr(8),
    difficulty: (r.optionalStr(9) as CourseDifficulty) || 'BEGINNER',
    total_duration_minutes: r.optionalNum(10),
    total_lessons: r.optionalNum(11),
    completed_lessons: r.optionalNum(12)
  };
}

export function mapBookRow(row: readonly unknown[]): Book {
  const r = new SqlRow(row);
  return {
    id: r.str(0),
    title: r.str(1),
    description: r.optionalStr(2),
    cover_path: r.optionalStr(3),
    category: r.optionalStr(4) ?? 'General',
    status: (r.optionalStr(5) as ResourceStatus) || 'NOT_STARTED',
    source_path: r.optionalStr(6),
    type: 'book',
    author: r.optionalStr(8),
    isbn: r.optionalStr(9),
    page_count: r.optionalNum(10),
    current_page: r.optionalNum(11),
    reading_percentage: r.num(12)
  };
}

export function mapResourceFragmentRow(row: readonly unknown[]): ResourceFragment {
  const r = new SqlRow(row);
  return {
    id: r.str(0),
    title: r.str(1),
    content: r.str(2),
    tags: r.optionalStr(3),
    created_at: r.optionalStr(4)
  };
}


// El scope persistido manda, con re-derivación honesta: si su ancla desapareció (historia
// conservada) o una fila legacy no declara ninguno, el efectivo se deriva de las anclas
// reales con la misma regla canónica (services/sessionScope.ts).
export function mapLearningSessionRow(row: readonly unknown[]): LearningSession {
  const r = new SqlRow(row);
  const resourceId = r.optionalStr(1);
  const lessonId = r.optionalStr(12);
  const declaredScope = r.optionalStr(14);
  const scope = resolveEffectiveStudySessionScope(
    STUDY_SESSION_SCOPES.includes(declaredScope as StudySessionScope)
      ? (declaredScope as StudySessionScope)
      : undefined,
    { resourceId, lessonId }
  );
  return {
    id: r.str(0),
    resource_id: resourceId,
    scope,
    started_at: r.strOr(2),
    ended_at: r.optionalStr(3),
    duration_minutes: r.num(4),
    inactive_seconds: r.num(5),
    mode: (r.optionalStr(6) as StudySessionMode) || 'flashcards',
    cards_reviewed: r.num(7),
    questions_answered: r.num(8),
    correct_answers: r.num(9),
    status: (r.optionalStr(10) as StudySessionStatus) || 'completed',
    resource_title: r.optionalStr(11),
    lesson_id: lessonId,
    lesson_title: r.optionalStr(13)
  };
}

export function mapNoteRow(row: readonly unknown[]): Note {
  const r = new SqlRow(row);
  return {
    id: r.str(0),
    resource_id: r.optionalStr(1),
    lesson_id: r.optionalStr(2),
    title: r.str(3),
    content: r.str(4),
    tags: r.optionalStr(5),
    created_at: r.strOr(6),
    updated_at: r.strOr(7)
  };
}

