import React, { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react';
import { dao, setDaoLanguage } from './db/dao.ts';
import { platformAdapter, platformPairWithHub } from './platform/index.ts';
import { readBackendUrl } from './platform/backend.ts';
import { flushConfiguredWriteQueue } from './platform/writeQueue.ts';
import { Shell } from './components/layout/Shell.tsx';
import { Dashboard } from './pages/Dashboard.tsx';
import { CommandPalette } from './components/common/CommandPalette.ts';
import { localMediaService } from './services/localMediaService.ts';
import { localAiRuntime } from './services/localAiRuntime.ts';
import { localEmbeddingEngine } from './lib/localEmbeddings/engine.ts';
import { embeddingMemoryReleaser, releaseOnPageHide } from './services/embeddingMemory.ts';
import { aiService } from './ai/aiService.ts';
import { useAppData } from './hooks/useAppData.ts';
import { useTheme } from './hooks/useTheme.ts';
import { useLanguage } from './hooks/useLanguage.ts';
import { useCommandPaletteHotkey } from './hooks/useCommandPaletteHotkey.ts';
import { useServiceWorkerUpdate } from './hooks/useServiceWorkerUpdate.ts';
import { useAppUpdate } from './hooks/useAppUpdate.ts';
import { LazyViewBoundary } from './components/common/LazyViewBoundary.tsx';
import {
  buildPaletteCatalog,
  navigateToDestination,
  resolveActionTab,
  type ConceptIndexRow,
  type LessonIndexRow,
  type ResourceIndexRow,
  type PracticeWorkIndexRow,
  type PaletteItem
} from './services/commandPalette.ts';
import { downloadJsonFile, exportSqliteFile, generateStaleBackupJson } from './db/exportImport.ts';
import {
  isStaleError,
  runWithStaleRetry,
  shouldResetStaleDismissal,
  shouldShowStaleBanner
} from './services/staleTabRecovery.ts';
import type { DemoPresetId } from './db/demoPresets.ts';
import { DemoSelectorModal } from './components/common/DemoSelectorModal.tsx';
import { HubPairing } from './components/hub/HubPairing.tsx';
import type { ResourceDestination } from './types/models.ts';
import { parseUrlState, serializeUrlState } from './services/deepLinking.ts';
import { Loader2, AlertTriangle, X, RotateCcw, RefreshCw, ArrowDownToLine } from 'lucide-react';
import { ConfirmDialog } from './components/common/ConfirmDialog.tsx';
import { Button } from './components/ui/index.tsx';

const Library = lazy(() => import('./pages/Library.tsx').then((m) => ({ default: m.Library })));
const LibraryImport = lazy(() => import('./pages/LibraryImport.tsx').then((m) => ({ default: m.LibraryImport })));
const DuplicateBrowse = lazy(() => import('./pages/DuplicateBrowse.tsx').then((m) => ({ default: m.DuplicateBrowse })));
const CourseDetail = lazy(() => import('./pages/CourseDetail.tsx').then((m) => ({ default: m.CourseDetail })));
const ReviewCenter = lazy(() => import('./pages/ReviewCenter.tsx').then((m) => ({ default: m.ReviewCenter })));
const NotesView = lazy(() => import('./pages/NotesView.tsx').then((m) => ({ default: m.NotesView })));
const ResourceDetail = lazy(() => import('./pages/ResourceDetail.tsx').then((m) => ({ default: m.ResourceDetail })));
const SettingsView = lazy(() => import('./pages/SettingsView.tsx').then((m) => ({ default: m.SettingsView })));
const FocusToday = lazy(() => import('./pages/FocusToday.tsx').then((m) => ({ default: m.FocusToday })));
const AnalyticsView = lazy(() => import('./pages/AnalyticsView.tsx').then((m) => ({ default: m.AnalyticsView })));
const GoalsView = lazy(() => import('./pages/GoalsView.tsx').then((m) => ({ default: m.GoalsView })));
const KnowledgeGraph = lazy(() => import('./pages/KnowledgeGraph.tsx').then((m) => ({ default: m.KnowledgeGraph })));
const AIAssistantDrawer = lazy(() =>
  import('./components/ai/AIAssistantDrawer.tsx').then((m) => ({ default: m.AIAssistantDrawer }))
);

const TabLoadingFallback: React.FC = () => {
  const { t } = useLanguage();
  return (
    <div
      className="flex flex-col items-center justify-center min-h-[300px] py-16 text-muted animate-fade-in"
      aria-live="polite"
    >
      <Loader2 className="w-7 h-7 animate-spin text-accent mb-2.5" aria-hidden="true" />
      <p className="text-secondary text-ink">{t('app.loadingView')}</p>
    </div>
  );
};

export const App: React.FC = () => {
  // Al abrir la app con el backend enlazado, la cola de escrituras
  // intenta su vaciado (V6b): las marcas hechas mientras el
  // anfitrión no respondía se fusionan al volver. A mejor esfuerzo:
  // sin enlace o sin anfitrión no hace nada.
  useEffect(() => {
    void flushConfiguredWriteQueue();
  }, []);

  const initialUrlState =
    typeof window !== 'undefined'
      ? parseUrlState(window.location.hash || window.location.search)
      : { tab: 'dashboard' };

  const [currentTab, setCurrentTab] = useState(initialUrlState.tab);
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(initialUrlState.courseId ?? null);
  const [selectedGoalId, setSelectedGoalId] = useState<string | null>(initialUrlState.goalId ?? null);
  const [initialLessonId, setInitialLessonId] = useState<string | null>(initialUrlState.lessonId ?? null);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(initialUrlState.noteId ?? null);
  const [selectedResourceId, setSelectedResourceId] = useState<string | null>(initialUrlState.resourceId ?? null);
  const [studyResourceId, setStudyResourceId] = useState<string | null>(initialUrlState.studyResourceId ?? null);
  const [studyLessonId, setStudyLessonId] = useState<string | null>(initialUrlState.studyLessonId ?? null);
  const [studyMode, setStudyMode] = useState<'flashcards' | 'practice' | 'mixed' | undefined>(
    initialUrlState.studyMode ?? undefined
  );
  const [aiResource, setAiResource] = useState<{ id?: string; label: string; lessonId?: string } | null>(null);
  const [isAIOpen, setIsAIOpen] = useState(false);
  const [scanReport, setScanReport] = useState<any>(null);
  const [graphVersion, setGraphVersion] = useState(0);
  const [appNotice, setAppNotice] = useState<string | null>(null);
  const [storageReport, setStorageReport] = useState(() => platformAdapter.getStorageReport());
  const [staleBannerDismissed, setStaleBannerDismissed] = useState(false);
  const [globalQuery, setGlobalQuery] = useState('');
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  const [isDemoSelectorOpen, setIsDemoSelectorOpen] = useState(false);

  const {
    loading,
    initError,
    kpis,
    courses,
    books,
    flashcards,
    notes,
    resources,
    practiceWork,
    recentSessions,
    goals,
    demoResourceIds,
    demoItemIds,
    hasDemoData,
    hasAnyData,
    dataVersion,
    selectedCourse,
    refreshData,
    selectCourse,
    retryInit
  } = useAppData(selectedCourseId);

  // Capacidad del adapter activo, no detección de plataforma: un cliente hub
  // emparejado no puede reemplazar ni vaciar la base del anfitrión, así que
  // las entradas a presets demo ni siquiera se ofrecen en ese modo.
  const canResetDatabase = platformAdapter.supportsDatabaseReset();
  const openDemoSelector = canResetDatabase ? () => setIsDemoSelectorOpen(true) : undefined;

  // A stale rejection must not stay silent: a destructive replacement
  // refused for staleness is reported to the user, not retried.
  const handleSelectDemoPreset = async (presetId: DemoPresetId) => {
    try {
      await platformAdapter.loadDemoPreset(presetId);
    } catch (err) {
      showStaleNavNotice(err);
      return;
    }
    await refreshData();
  };

  const handleResetClean = async () => {
    try {
      await platformAdapter.resetClean();
    } catch (err) {
      showStaleNavNotice(err);
      return;
    }
    await refreshData();
  };

  const handleRemoveDemoData = async () => {
    try {
      await platformAdapter.removeDemoData();
    } catch (err) {
      showStaleNavNotice(err);
      return;
    }
    await refreshData();
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const targetHash = serializeUrlState({
      tab: currentTab,
      courseId: selectedCourseId,
      lessonId: initialLessonId,
      resourceId: selectedResourceId,
      noteId: selectedNoteId,
      goalId: selectedGoalId,
      studyResourceId,
      studyLessonId,
      studyMode
    });
    if (window.location.hash !== targetHash) {
      window.history.replaceState(null, '', targetHash || window.location.pathname);
    }
  }, [
    currentTab,
    selectedCourseId,
    initialLessonId,
    selectedResourceId,
    selectedNoteId,
    selectedGoalId,
    studyResourceId,
    studyLessonId,
    studyMode
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = () => {
      const parsed = parseUrlState(window.location.hash || window.location.search);
      setCurrentTab(parsed.tab);
      setSelectedCourseId(parsed.courseId ?? null);
      setInitialLessonId(parsed.lessonId ?? null);
      setSelectedResourceId(parsed.resourceId ?? null);
      setSelectedNoteId(parsed.noteId ?? null);
      setSelectedGoalId(parsed.goalId ?? null);
      setStudyResourceId(parsed.studyResourceId ?? null);
      setStudyLessonId(parsed.studyLessonId ?? null);
      setStudyMode(parsed.studyMode ?? undefined);
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  /** Reload the winning snapshot first, then re-read app data. */
  const refreshAfterStale = useCallback(async () => {
    await platformAdapter.ensureFresh();
    await refreshData();
  }, [refreshData]);

  const showStaleNavNotice = (err: unknown) => {
    setAppNotice(t(isStaleError(err) ? 'app.staleNavFailed' : 'app.navFailed'));
  };

  const handleSelectCourse = async (id: string) => {
    setSelectedCourseId(id);
    try {
      await runWithStaleRetry(() => selectCourse(id), refreshAfterStale);
    } catch (err) {
      showStaleNavNotice(err);
      return;
    }
    setCurrentTab('course_detail');
  };

  const handleNavigateTab = (tab: string) => {
    setSelectedCourseId(null);
    setSelectedGoalId(null);
    setInitialLessonId(null);
    setSelectedNoteId(null);
    setSelectedResourceId(null);
    setStudyResourceId(null);
    setStudyLessonId(null);
    setGlobalQuery('');
    setCurrentTab(tab);
  };

  /** Opens a resource in its dedicated view (state navigation, no router). */
  const handleOpenResource = async (resourceId: string) => {
    try {
      await runWithStaleRetry(async () => {
        const kind = await dao.resolveNodeKind(resourceId);
        if (kind === 'course') {
          setInitialLessonId(null);
          await handleSelectCourse(resourceId);
          return;
        }
        if (kind === 'lesson') {
          await handleOpenLesson(resourceId);
          return;
        }
        if (kind === 'note') {
          handleOpenNote(resourceId);
          return;
        }
        if (kind === 'concept') {
          handleOpenConcept(resourceId);
          return;
        }
        if (kind === 'module') {
          const courseId = await dao.getCourseIdForModule(resourceId);
          if (courseId) {
            setInitialLessonId(null);
            await handleSelectCourse(courseId);
            return;
          }
        }
        setSelectedResourceId(resourceId);
        setSelectedCourseId(null);
        setCurrentTab('resource_detail');
      }, refreshAfterStale);
    } catch (err) {
      // Inner handlers already retry and notify; this catch covers only a
      // stale rejection from the resolveNodeKind / getCourseIdForModule reads.
      showStaleNavNotice(err);
    }
  };

  const handleOpenConcept = (conceptId: string) => {
    setSelectedResourceId(conceptId);
    setSelectedCourseId(null);
    setCurrentTab('resource_detail');
  };

  const handleOpenLesson = async (lessonId: string) => {
    try {
      const courseId = await runWithStaleRetry(() => dao.getCourseIdForLesson(lessonId), refreshAfterStale);
      if (courseId) {
        setInitialLessonId(lessonId);
        await handleSelectCourse(courseId);
      }
    } catch (err) {
      showStaleNavNotice(err);
    }
  };

  const handleOpenNote = (noteId: string) => {
    setSelectedNoteId(noteId);
    setSelectedCourseId(null);
    setSelectedResourceId(null);
    setCurrentTab('notes');
  };

  const handleStudyResource = (resourceId: string, mode?: 'flashcards' | 'practice' | 'mixed') => {
    setStudyResourceId(resourceId);
    setStudyLessonId(null);
    setStudyMode(mode);
    setCurrentTab('review');
  };

  const handleStudyLesson = async (lessonId: string, mode?: 'flashcards' | 'practice' | 'mixed') => {
    try {
      const courseId = await runWithStaleRetry(() => dao.getCourseIdForLesson(lessonId), refreshAfterStale);
      setStudyResourceId(courseId);
      setStudyLessonId(lessonId);
      setStudyMode(mode);
      setCurrentTab('review');
    } catch (err) {
      showStaleNavNotice(err);
    }
  };

  const handleExplainResource = (resourceId: string, label: string, lessonId?: string) => {
    setAiResource({ id: resourceId, label, lessonId });
    setIsAIOpen(true);
  };

  /** Deterministic entity target shared by palette, search, graph, Today and Goals. */
  const handleOpenDestination = (destination: ResourceDestination) => {
    switch (destination.tab) {
      case 'course':
        if (destination.lessonId) void handleOpenLesson(destination.lessonId);
        else void handleSelectCourse(destination.resourceId);
        return;
      case 'note':
        handleOpenNote(destination.noteId);
        return;
      case 'concept':
        handleOpenConcept(destination.conceptId);
        return;
      case 'resource':
        void handleOpenResource(destination.resourceId);
        return;
      case 'goals':
        handleNavigateTab('goals');
        setSelectedGoalId(destination.goalId ?? null);
        return;
      case 'library':
        handleNavigateTab('library');
        return;
      default:
        return;
    }
  };

  const { t, effective } = useLanguage();
  const { state: swUpdate, acceptUpdate } = useServiceWorkerUpdate();
  // Actualización de escritorio (Tauri): el hook dispara el chequeo silencioso
  // de arranque; el banner solo aparece si hay algo que ofrecer o ya instalado.
  const { state: appUpdate, install: installAppUpdate, restart: restartAppUpdate } = useAppUpdate();
  const [updateBannerDismissedVersion, setUpdateBannerDismissedVersion] = useState<string | null>(null);
  const [confirmingAppRestart, setConfirmingAppRestart] = useState(false);
  const showAppUpdateBanner =
    appUpdate.status === 'installing' ||
    appUpdate.status === 'installed' ||
    (appUpdate.status === 'available' && appUpdate.availableVersion !== updateBannerDismissedVersion);
  const appUpdatePercent =
    appUpdate.progress && appUpdate.progress.total !== null && appUpdate.progress.total > 0
      ? Math.floor((appUpdate.progress.downloaded / appUpdate.progress.total) * 100)
      : null;

  /** Global stale-tab banner (visible in EVERY view). A dismissal lasts only
   * for the current stale episode: the next episode shows it again. */
  useEffect(() => {
    const unsubscribe = platformAdapter.subscribeStorage((report) => {
      setStorageReport(report);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (shouldResetStaleDismissal(storageReport.state)) {
      setStaleBannerDismissed(false);
    }
  }, [storageReport.state]);

  const handleStaleReload = async () => {
    try {
      await refreshAfterStale();
      if (platformAdapter.getStorageReport().state === 'stale-other-tab') {
        setAppNotice(t('app.staleReloadFailed'));
      }
    } catch {
      setAppNotice(t('app.staleReloadFailed'));
    }
  };

  /** JSON backup of this tab's losing in-memory edit; the tab stays stale until reload. */
  const handleStaleBackup = () => {
    const dump = generateStaleBackupJson();
    if (!dump) {
      setAppNotice(t('app.staleBackupFailed'));
      return;
    }
    downloadJsonFile(dump, `crossedarts-stale-backup-${new Date().toISOString().slice(0, 10)}.json`);
    setAppNotice(t('app.staleBackupSaved'));
  };

  const showStaleBanner = shouldShowStaleBanner(storageReport, staleBannerDismissed);

  useEffect(() => {
    setDaoLanguage(effective);
    platformAdapter.setLanguage(effective);
  }, [effective]);

  /** Releases the resident embedding model after inactivity; the releaser
   * itself refuses to unload while the engine is busy. */
  useEffect(() => {
    const unsubscribe = localEmbeddingEngine.subscribe((status) => {
      if (status === 'ready') embeddingMemoryReleaser.touch();
    });
    const onPageHide = () => {
      // `pagehide` may be the last chance to free the model: cancel the timer
      // AND release (never while indexing or loading).
      void releaseOnPageHide(embeddingMemoryReleaser);
    };
    if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide);
    return () => {
      unsubscribe();
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide);
      embeddingMemoryReleaser.dispose();
    };
  }, []);

  /** One-time cleanup of legacy image-occlusion cards that stored the bitmap twice;
   * a failure never blocks the app. */
  useEffect(() => {
    if (loading || initError) return;
    dao.pruneDuplicateOcclusionImageUrls().catch((err) => {
      console.warn('No se pudo limpiar la imagen duplicada de tarjetas de oclusión:', err);
    });
  }, [loading, initError]);

  const handleMountLocalFolder = async () => {
    if (!platformAdapter.supportsDirectoryPick()) {
      // Browser capability notice shown in the app UI itself (not a native alert()).
      setAppNotice(t('app.fsNotice'));
      return;
    }

    try {
      const allLessons: { id: string; title: string; media_url?: string }[] = [];
      const coursesWithModules = await dao.getCoursesWithModules();
      for (const c of coursesWithModules) {
        if (c.modules) {
          for (const m of c.modules) {
            if (m.lessons) {
              for (const l of m.lessons) {
                allLessons.push({ id: l.id, title: l.title, media_url: l.media_url });
              }
            }
          }
        }
      }

      const report = await localMediaService.pickAndScanDirectory(allLessons);
      setScanReport(report);
    } catch (e: any) {
      if (e.name !== 'AbortError') {
        console.warn('Error escaneando carpeta local:', e);
      }
    }
  };

  const handleGraphMutated = () => {
    setGraphVersion((v) => v + 1);
    // open reads it again.
    paletteLoadRef.current = null;
    // After content changes, the semantic index regenerates in the background, deduplicated.
    localAiRuntime.scheduleIndexing(aiService.getSettings().provider);
  };

  const [theme, toggleTheme] = useTheme();
  const [lessonIndex, setLessonIndex] = useState<LessonIndexRow[]>([]);
  const [conceptIndex, setConceptIndex] = useState<ConceptIndexRow[]>([]);
  const [resourceIndex, setResourceIndex] = useState<ResourceIndexRow[]>([]);
  const [practiceIndex, setPracticeIndex] = useState<PracticeWorkIndexRow[]>([]);
  const [continueTarget, setContinueTarget] = useState<{
    courseId: string;
    lessonId: string;
    courseTitle: string;
    lessonTitle: string;
  } | null>(null);

  const paletteOpenRef = useRef(false);
  const paletteLoadRef = useRef<Promise<void> | null>(null);

  /** Flat palette index, built on open and DEDUPLICATED across consecutive opens.
   * It lives here, not in useAppData: loading a PDF per imported document at
   * app start would tax every launch for a single Ctrl+K. */
  const ensurePaletteIndex = useCallback(async () => {
    if (paletteLoadRef.current) return paletteLoadRef.current;
    const job = (async () => {
      try {
        const [lessons, concepts, resources, practiceRows] = await Promise.all([
          dao.getLessonIndex(),
          dao.getConceptIndex(),
          dao.getResourceIndex(),
          dao.getPracticeWorkIndex()
        ]);
        setLessonIndex(lessons);
        setConceptIndex(concepts);
        setResourceIndex(resources);
        setPracticeIndex(practiceRows);
      } catch (e) {
        console.warn('No se pudo preparar el índice de la paleta de comandos:', e);
      }
    })();
    paletteLoadRef.current = job;
    return job;
  }, []);

  const openPalette = useCallback(() => {
    paletteOpenRef.current = true;
    // Palette and AI drawer are mutually exclusive so Escape and focus never overlap.
    setIsAIOpen(false);
    setAiResource(null);
    setIsPaletteOpen(true);
    void ensurePaletteIndex();
  }, [ensurePaletteIndex]);

  const closePalette = useCallback(() => {
    paletteOpenRef.current = false;
    setIsPaletteOpen(false);
  }, []);

  const togglePalette = useCallback(() => {
    if (paletteOpenRef.current) closePalette();
    else openPalette();
  }, [openPalette, closePalette]);

  /** Hotkey inert while not ready: without this, Ctrl+K during startup left the
   * palette open and it appeared on its own once loading finished. */
  useCommandPaletteHotkey(loading || initError ? () => undefined : togglePalette);

  /** "Continue learning": next pending lesson of the in-progress course first. */
  useEffect(() => {
    if (!isPaletteOpen) return;
    let cancelled = false;

    const candidate =
      courses.find((course) => course.status === 'IN_PROGRESS') ??
      courses.find((course) => course.status === 'NOT_STARTED');
    if (!candidate) {
      setContinueTarget(null);
      return;
    }

    dao
      .getNextLessonForCourse(candidate.id)
      .then((result) => {
        if (cancelled || !result) return;
        setContinueTarget({
          courseId: candidate.id,
          lessonId: result.lesson.id,
          courseTitle: candidate.title,
          lessonTitle: result.lesson.title
        });
      })
      .catch(() => {
        if (!cancelled) setContinueTarget(null);
      });

    return () => {
      cancelled = true;
    };
  }, [isPaletteOpen, courses]);

  const paletteItems = useMemo(
    () =>
      buildPaletteCatalog(
        {
          courses,
          books,
          notes,
          lessons: lessonIndex,
          concepts: conceptIndex,
          resources: resourceIndex,
          practiceWork: practiceIndex,
          goals,
          pendingReviews: kpis?.pending_reviews ?? 0,
          continueTarget,
          isDarkTheme: theme === 'dark'
        },
        effective
      ),
    [
      courses,
      books,
      notes,
      lessonIndex,
      conceptIndex,
      resourceIndex,
      practiceIndex,
      goals,
      kpis,
      continueTarget,
      theme,
      effective
    ]
  );

  const handlePaletteExecute = (item: PaletteItem) => {
    if (item.destination) {
      navigateToDestination(item.destination, {
        openCourse: (id) => {
          if (id) void handleSelectCourse(id);
        },
        openLesson: (id) => {
          void handleOpenLesson(id);
        },
        openNote: handleOpenNote,
        openConcept: handleOpenConcept,
        openResource: (id) => {
          void handleOpenResource(id);
        },
        openLibrary: () => handleNavigateTab('library'),
        openGoals: (goalId) => {
          handleNavigateTab('goals');
          setSelectedGoalId(goalId ?? null);
        }
      });
      return;
    }

    const tab = resolveActionTab(item.id);
    if (tab) {
      handleNavigateTab(tab);
      return;
    }

    switch (item.id) {
      case 'accion:review':
        setStudyResourceId(null);
        setStudyLessonId(null);
        setStudyMode(undefined);
        setCurrentTab('review');
        return;
      case 'accion:ai':
        setAiResource(null);
        setIsAIOpen(true);
        return;
      case 'accion:mount-folder':
        void handleMountLocalFolder();
        return;
      case 'accion:backup':
        void exportSqliteFile();
        return;
      case 'accion:theme':
        toggleTheme();
        return;
      case 'accion:demos':
        if (canResetDatabase) setIsDemoSelectorOpen(true);
        return;
      default:
        return;
    }
  };

  if (loading) {
    return (
      <div
        className="h-screen w-screen flex flex-col items-center justify-center bg-canvas text-ink gap-3"
        role="status"
        aria-live="polite"
      >
        <Loader2 className="animate-spin text-accent" size={36} />
        <p className="text-secondary font-semibold tracking-wide">{t('app.dbLoading')}</p>
        <span className="text-meta">{t('app.dbLoadingSub')}</span>
      </div>
    );
  }

  /** DB init failure, checked BEFORE mounting any data view: previously it was only
   * logged and child views leaked "Database not initialized". Data is never wiped
   * automatically; destruction still needs explicit confirmation in Settings. */
  if (initError) {
    // Hub pairing: code 'hub-pairing' means no token yet (contract §5) — show the
    // pairing screen instead of the generic failure card.
    if (initError.code === 'hub-pairing') {
      return (
        <div className="flex min-h-screen w-screen items-center justify-center bg-canvas px-5 py-12 text-ink">
          <HubPairing onPaired={() => void retryInit()} onPair={platformPairWithHub} />
        </div>
      );
    }
    return (
      <div className="flex min-h-screen w-screen items-center justify-center bg-canvas px-5 py-12 text-ink">
        <div
          role="alert"
          className="w-full max-w-lg space-y-4 rounded-xl border border-error/30 bg-surface p-6 text-center shadow-card"
        >
          <AlertTriangle size={30} className="mx-auto text-error" aria-hidden="true" />
          <div className="space-y-2">
            <h1 className="type-display text-ink">{t('app.dbErrorTitle')}</h1>
            <p className="text-body leading-relaxed text-muted">{initError.message}</p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <Button variant="solid" onClick={() => void retryInit()}>
              <RotateCcw size={15} aria-hidden="true" />
              {initError.retryable ? t('app.retry') : t('app.retryLoading')}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                if (typeof window !== 'undefined') window.location.reload();
              }}
            >
              {t('app.reloadApp')}
            </Button>
            {initError.code === 'corrupt-storage' && (
              <Button variant="outline" onClick={() => void platformAdapter.exportPersistedRecovery()}>
                {t('app.saveRecovery')}
              </Button>
            )}
          </div>
          <p className="text-micro text-faint">{t('app.dbPersistNote')}</p>
        </div>
      </div>
    );
  }

  return (
    <>
      <Shell
        currentTab={currentTab}
        onNavigate={handleNavigateTab}
        onOpenAI={() => {
          setAiResource(null);
          setIsAIOpen(true);
        }}
        onOpenCommandPalette={openPalette}
        paletteOpen={isPaletteOpen}
      >
        <>
          {showAppUpdateBanner && (
            <div
              role="status"
              aria-live="polite"
              className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-accent/30 bg-accent-soft px-3 py-2.5 text-secondary text-ink"
            >
              <ArrowDownToLine size={15} className="shrink-0 text-accent" aria-hidden="true" />
              <span className="flex-1 min-w-[12rem]">
                {appUpdate.status === 'available' && (
                  <>
                    <strong className="font-semibold">{t('update.bannerTitle')}</strong>{' '}
                    {t('update.bannerBody', { version: appUpdate.availableVersion ?? '' })}
                  </>
                )}
                {appUpdate.status === 'installing' && (
                  <>
                    {t('update.installing')}
                    {appUpdatePercent !== null ? ` ${t('update.progress', { percent: appUpdatePercent })}` : ''}
                  </>
                )}
                {appUpdate.status === 'installed' && <>{t('update.installed')}</>}
              </span>
              {appUpdate.status === 'available' && (
                <>
                  <Button variant="solid" onClick={installAppUpdate}>
                    {t('update.installButton')}
                  </Button>
                  <Button
                    variant="quiet"
                    onClick={() => setUpdateBannerDismissedVersion(appUpdate.availableVersion)}
                    aria-label={t('update.bannerDismiss')}
                    className="min-h-[44px] min-w-[44px] px-0 shrink-0 text-faint hover:bg-transparent active:scale-100 transition-none"
                  >
                    <X size={14} />
                  </Button>
                </>
              )}
              {appUpdate.status === 'installing' && (
                <Button variant="solid" disabled>
                  {t('update.installing')}
                </Button>
              )}
              {appUpdate.status === 'installed' && (
                <Button variant="solid" onClick={() => setConfirmingAppRestart(true)}>
                  {t('update.restartButton')}
                </Button>
              )}
            </div>
          )}

          <ConfirmDialog
            isOpen={confirmingAppRestart}
            title={t('update.restartConfirmTitle')}
            consequence={t('update.restartConfirmBody')}
            confirmLabel={t('update.restartButton')}
            tone="default"
            onConfirm={() => {
              setConfirmingAppRestart(false);
              restartAppUpdate();
            }}
            onCancel={() => setConfirmingAppRestart(false)}
          />

          {swUpdate.hasUpdate && (
            <div
              role="status"
              aria-live="polite"
              className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-accent/30 bg-accent-soft px-3 py-2.5 text-secondary text-ink"
            >
              <RefreshCw size={15} className="shrink-0 text-accent" aria-hidden="true" />
              <span className="flex-1 min-w-[12rem]">
                <strong className="font-semibold">{t('app.updateTitle')}</strong> {t('app.updateBody')}
              </span>
              <Button variant="solid" onClick={acceptUpdate} disabled={swUpdate.status === 'activating'}>
                {swUpdate.status === 'activating' ? t('app.updating') : t('app.updateNow')}
              </Button>
            </div>
          )}

          {showStaleBanner && (
            <div
              role="alert"
              className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2.5 text-secondary text-ink"
            >
              <AlertTriangle size={15} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
              <span className="flex-1 min-w-[12rem]">
                {t('app.staleBanner')}
                {storageReport.hasUnsavedStaleEdit ? ` ${t('app.staleBannerUnsaved')}` : ''}
              </span>
              <Button variant="solid" onClick={() => void handleStaleReload()} className="min-h-[44px]">
                {t('app.staleReload')}
              </Button>
              {storageReport.hasUnsavedStaleEdit && (
                <Button variant="outline" onClick={handleStaleBackup} className="min-h-[44px]">
                  {t('app.staleBackup')}
                </Button>
              )}
              <Button
                variant="quiet"
                onClick={() => setStaleBannerDismissed(true)}
                aria-label={t('app.staleBannerDismiss')}
                className="min-h-[44px] min-w-[44px] px-0 shrink-0 text-faint hover:bg-transparent active:scale-100 transition-none"
              >
                <X size={14} />
              </Button>
            </div>
          )}

          {appNotice && (
            <div
              role="status"
              aria-live="polite"
              className="mb-6 flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2.5 text-secondary text-ink"
            >
              <AlertTriangle size={15} className="mt-0.5 shrink-0 text-warning" />
              <span className="flex-1">{appNotice}</span>
              <Button
                variant="quiet"
                size="sm"
                onClick={() => setAppNotice(null)}
                aria-label={t('app.dismissNotice')}
                className="h-auto px-0 shrink-0 text-faint hover:bg-transparent active:scale-100 transition-none"
              >
                <X size={14} />
              </Button>
            </div>
          )}

          {currentTab === 'dashboard' && (
            <Dashboard
              kpis={kpis}
              courses={courses}
              books={books}
              resources={resources}
              practiceWork={practiceWork}
              recentSessions={recentSessions}
              onSelectCourse={handleSelectCourse}
              onOpenLesson={handleOpenLesson}
              onOpenResource={handleOpenResource}
              onNavigate={handleNavigateTab}
              onOpenDemoSelector={openDemoSelector}
              demoItemIds={demoItemIds}
            />
          )}

          <LazyViewBoundary resetKey={currentTab}>
            <Suspense fallback={<TabLoadingFallback />}>
              {currentTab === 'focus' && (
                <FocusToday
                  kpis={kpis}
                  courses={courses}
                  books={books}
                  practiceWork={practiceWork}
                  goals={goals}
                  recentSessions={recentSessions}
                  refreshSignal={dataVersion}
                  onNavigate={handleNavigateTab}
                  onOpenDestination={handleOpenDestination}
                />
              )}

              {currentTab === 'analytics' && (
                <AnalyticsView courses={courses} books={books} practiceWork={practiceWork} />
              )}

              {currentTab === 'goals' && (
                <GoalsView
                  goals={goals}
                  courses={courses}
                  books={books}
                  practiceWork={practiceWork}
                  initialGoalId={selectedGoalId}
                  refreshSignal={dataVersion}
                  onRefresh={refreshData}
                />
              )}

              {currentTab === 'library' && (
                <Library
                  courses={courses}
                  books={books}
                  initialQuery={globalQuery}
                  onSelectCourse={handleSelectCourse}
                  onMountLocalFolder={handleMountLocalFolder}
                  scanReport={scanReport}
                  onDismissReport={() => setScanReport(null)}
                  onUpdateBookProgress={refreshData}
                  onDocumentImported={handleGraphMutated}
                  onStudyResource={handleStudyResource}
                  onExplainResource={handleExplainResource}
                  onOpenResource={handleOpenResource}
                  onOpenNote={handleOpenNote}
                  onOpenConcept={handleOpenConcept}
                  onOpenGoals={(goalId) => {
                    handleNavigateTab('goals');
                    setSelectedGoalId(goalId ?? null);
                  }}
                  onOpenDemoSelector={openDemoSelector}
                  onOpenBackendImport={readBackendUrl() ? () => handleNavigateTab('import') : undefined}
                  demoResourceIds={demoResourceIds}
                />
              )}

              {currentTab === 'import' && (
                <LibraryImport
                  onBack={() => handleNavigateTab('library')}
                  onOpenSettings={() => handleNavigateTab('settings')}
                  onOpenDuplicate={() => handleNavigateTab('duplicate')}
                />
              )}

              {currentTab === 'duplicate' && <DuplicateBrowse onBack={() => handleNavigateTab('import')} />}

              {currentTab === 'course_detail' && selectedCourse && (
                <CourseDetail
                  course={selectedCourse}
                  initialLessonId={initialLessonId}
                  onBack={() => {
                    setSelectedCourseId(null);
                    setInitialLessonId(null);
                    setCurrentTab('library');
                  }}
                  onRefresh={refreshData}
                  onStudyResource={handleStudyResource}
                  onStudyLesson={handleStudyLesson}
                  onExplainResource={handleExplainResource}
                  onOpenNote={handleOpenNote}
                  onOpenResource={handleOpenResource}
                  onOpenConcept={handleOpenConcept}
                />
              )}

              {currentTab === 'resource_detail' && selectedResourceId && (
                <ResourceDetail
                  resourceId={selectedResourceId}
                  onBack={() => {
                    setSelectedResourceId(null);
                    setCurrentTab('library');
                  }}
                  onRefresh={refreshData}
                  onOpenResource={handleOpenResource}
                  onOpenNote={handleOpenNote}
                  onOpenConcept={handleOpenConcept}
                  onStudyResource={handleStudyResource}
                  onExplainResource={handleExplainResource}
                />
              )}

              {currentTab === 'review' && (
                <ReviewCenter
                  flashcards={flashcards}
                  initialResourceId={studyResourceId}
                  initialLessonId={studyLessonId}
                  initialMode={studyMode}
                  onRefresh={refreshData}
                />
              )}

              {currentTab === 'graph' && (
                <KnowledgeGraph
                  version={graphVersion}
                  onOpenResource={handleOpenResource}
                  onOpenLesson={handleOpenLesson}
                  onOpenNote={handleOpenNote}
                  onOpenConcept={handleOpenConcept}
                  onStudyResource={handleStudyResource}
                  onNavigate={handleNavigateTab}
                  onGraphMutated={handleGraphMutated}
                />
              )}

              {currentTab === 'notes' && (
                <NotesView notes={notes} initialNoteId={selectedNoteId} onRefresh={refreshData} />
              )}

              {currentTab === 'settings' && (
                <SettingsView
                  onDataReset={refreshData}
                  onOpenDemoSelector={openDemoSelector}
                  onNavigate={handleNavigateTab}
                />
              )}
            </Suspense>
          </LazyViewBoundary>
        </>
      </Shell>

      <Suspense fallback={null}>
        <AIAssistantDrawer
          isOpen={isAIOpen}
          onClose={() => {
            setIsAIOpen(false);
            setAiResource(null);
          }}
          activeContext={aiResource?.label || (selectedCourse ? selectedCourse.title : currentTab)}
          activeResourceId={aiResource?.id || selectedCourse?.id}
          activeLessonId={aiResource?.lessonId}
          onOpenCitation={(citation) => {
            // Citation targets resolve through handleOpenResource, like graph and palette.
            if (citation.navigate) void handleOpenResource(citation.navigate.id);
          }}
          onOpenSettings={() => {
            setIsAIOpen(false);
            handleNavigateTab('settings');
          }}
        />
      </Suspense>

      <CommandPalette
        isOpen={isPaletteOpen}
        onClose={closePalette}
        items={paletteItems}
        onExecute={handlePaletteExecute}
        onSearchAll={(q) => {
          handleNavigateTab('library');
          setGlobalQuery(q);
        }}
      />

      <DemoSelectorModal
        isOpen={isDemoSelectorOpen}
        onClose={() => setIsDemoSelectorOpen(false)}
        onSelectPreset={handleSelectDemoPreset}
        onResetClean={handleResetClean}
        onRemoveDemoData={handleRemoveDemoData}
        hasExistingData={hasAnyData}
        hasDemoData={hasDemoData}
      />
    </>
  );
};
