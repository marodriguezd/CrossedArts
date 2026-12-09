import { useState, useEffect, useCallback } from 'react';
import { platformAdapter, type DbInitFailure } from '../platform/index.ts';
import { dao } from '../db/dao.ts';
import type { KPIMetrics, Course, Book, Flashcard, Note, LearningSession, LearningResource, PracticeWork, LearningGoal } from '../types/models.ts';

export interface AppDataState {
  loading: boolean;
  /** Terminal initialization failure: while non-null the app must NOT render data views
   * (doing so leaked "Database not initialized" from getDatabase()). */
  initError: DbInitFailure | null;
  kpis: KPIMetrics | null;
  courses: Course[];
  books: Book[];
  flashcards: Flashcard[];
  notes: Note[];
  resources: LearningResource[];
  practiceWork: PracticeWork[];
  recentSessions: LearningSession[];
  goals: LearningGoal[];
  /** Monotonic counter of successful refreshes: views deriving query-backed data outside
   * refreshData (goal minutes) use it as their refetch signal. */
  dataVersion: number;
  selectedCourse: Course | null;
  refreshData: () => Promise<void>;
  selectCourse: (id: string | null) => Promise<void>;
  retryInit: () => Promise<void>;
}

export function useAppData(selectedCourseId: string | null): AppDataState {
  const [loading, setLoading] = useState(true);
  const [initError, setInitError] = useState<DbInitFailure | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [kpis, setKpis] = useState<KPIMetrics | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);
  const [books, setBooks] = useState<Book[]>([]);
  const [flashcards, setFlashcards] = useState<Flashcard[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [resources, setResources] = useState<LearningResource[]>([]);
  const [practiceWork, setPracticeWork] = useState<PracticeWork[]>([]);
  const [recentSessions, setRecentSessions] = useState<LearningSession[]>([]);
  const [goals, setGoals] = useState<LearningGoal[]>([]);
  const [dataVersion, setDataVersion] = useState(0);
  const [selectedCourse, setSelectedCourse] = useState<Course | null>(null);

  const refreshData = useCallback(async () => {
    try {
      // ensureFresh() reloads in-memory state BEFORE reading if another tab persisted newer.
      await platformAdapter.ensureFresh();
      const [k, c, b, f, n, s, r, pw, g] = await Promise.all([
        dao.getKPIs(),
        dao.getCourses(),
        dao.getBooks(),
        dao.getFlashcards(),
        dao.getNotes(),
        dao.getRecentStudySessions(4),
        dao.getLearningResources(),
        dao.getAllPracticeWork(),
        dao.getGoals()
      ]);
      setKpis(k);
      setCourses(c);
      setBooks(b);
      setFlashcards(f);
      setNotes(n);
      setRecentSessions(s);
      setResources(r);
      setPracticeWork(pw);
      setGoals(g);
      // Only a successful refresh advances the version.
      setDataVersion(v => v + 1);

      if (selectedCourseId) {
        const fullCourse = await dao.getCourseById(selectedCourseId);
        setSelectedCourse(fullCourse);
      }
    } catch (err) {
      console.error('Error cargando datos de SQLite:', err);
    }
  }, [selectedCourseId]);

  const selectCourse = useCallback(async (id: string | null) => {
    if (!id) {
      setSelectedCourse(null);
      return;
    }
    const fullCourse = await dao.getCourseById(id);
    setSelectedCourse(fullCourse);
  }, []);

  /** Initialization. openDatabase() is concurrency-safe (shared promise), so StrictMode's
   * double mount shares ONE operation. A failure is first-class state: previously
   * `finally` set loading=false even on failure and the app rendered without a DB. */
  useEffect(() => {
    let mounted = true;
    const initApp = async () => {
      try {
        await platformAdapter.openDatabase();
        if (!mounted) return;
        await refreshData();
        if (mounted) setInitError(null);
      } catch (err: any) {
        if (!mounted) return;
        const failure = err?.failure ?? {
          code: 'unknown' as const,
          message: 'No se pudo inicializar la base de datos local. Vuelve a cargar la aplicación.',
          retryable: true,
          detail: err?.message
        };
        console.error('Error inicializando base de datos:', failure.detail || failure.message);
        setInitError(failure);
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    };
    initApp();

    return () => {
      mounted = false;
    };
  }, [refreshData, retryToken]);

  const retryInit = useCallback(async () => {
    setLoading(true);
    setInitError(null);
    setRetryToken(t => t + 1);
  }, []);

  return {
    loading,
    initError,
    retryInit,
    kpis,
    courses,
    books,
    flashcards,
    notes,
    resources,
    practiceWork,
    recentSessions,
    goals,
    dataVersion,
    selectedCourse,
    refreshData,
    selectCourse
  };
}
