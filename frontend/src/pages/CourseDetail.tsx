import React, { useState, useEffect, useCallback } from 'react';
import { useLanguage } from '../hooks/useLanguage.ts';
import { Course, Lesson } from '../types/models.ts';
import {
  ArrowLeft,
  CheckCircle,
  Circle,
  Play,
  BookOpen,
  Clock,
  AlertCircle,
  Brain,
  Sparkles,
  ListChecks,
  Plus,
  Trash2,
  Layers,
  ArrowUp,
  ArrowDown,
  ArrowRight,
  FolderCheck,
  Check
} from 'lucide-react';
import { dao } from '../db/dao.ts';
import { platformAdapter } from '../platform/index.ts';
import { ConfirmDialog } from '../components/common/ConfirmDialog.tsx';
import { describeDestructiveAction, filterCourseLessons } from '../services/domainLogic.ts';
import { deriveStagesFromModules } from '../services/mountainPath.ts';
import { MountainProgress } from '../components/dashboard/MountainProgress.tsx';
import { LessonWorkspace } from '../components/lesson/LessonWorkspace.tsx';
import {
  Button,
  Badge,
  Alert,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  SearchInput,
  cn,
  resolveProgress
} from '../components/ui/index.tsx';
import { Input } from '../components/ui/input.tsx';
import { Label } from '../components/ui/label.tsx';
import { Progress } from '../components/ui/progress.tsx';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../components/ui/select.tsx';

interface CourseDetailProps {
  course: Course;
  onBack: () => void;
  onRefresh: () => void;
  initialLessonId?: string | null;
  onStudyResource?: (resourceId: string, mode?: 'flashcards' | 'practice' | 'mixed') => void;
  onStudyLesson?: (lessonId: string, mode?: 'flashcards' | 'practice' | 'mixed') => void;
  onExplainResource?: (resourceId: string, label: string, lessonId?: string) => void;
  onOpenNote?: (noteId: string) => void;
  onOpenResource?: (resourceId: string) => void;
  onOpenConcept?: (conceptId: string) => void;
}

export const CourseDetail: React.FC<CourseDetailProps> = ({
  course,
  onBack,
  onRefresh,
  initialLessonId,
  onStudyResource,
  onStudyLesson,
  onExplainResource,
  onOpenNote,
  onOpenResource,
  onOpenConcept
}) => {
  const { t, effective } = useLanguage();
  const findLesson = (lessonId?: string | null): Lesson | null => {
    if (!lessonId) return null;
    for (const mod of course.modules || []) {
      const found = mod.lessons?.find((l) => l.id === lessonId);
      if (found) return found;
    }
    return null;
  };

  const findModuleTitle = (lessonId: string): string => {
    for (const mod of course.modules || []) {
      if (mod.lessons?.some((l) => l.id === lessonId)) return mod.title;
    }
    return '';
  };

  const [selectedLesson, setSelectedLesson] = useState<Lesson | null>(
    findLesson(initialLessonId) || course.modules?.[0]?.lessons?.[0] || null
  );
  const [feedbackMsg, setFeedbackMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    action: 'delete-course' | 'delete-module' | 'delete-lesson';
    targetId: string;
    label: string;
    impact?: { flashcards: number };
  } | null>(null);
  const [nextLesson, setNextLesson] = useState<{
    id: string;
    title: string;
    moduleTitle: string;
    allCompleted: boolean;
  } | null>(null);

  // Lightweight organization forms
  const [newModuleTitle, setNewModuleTitle] = useState('');
  const [newLessonModuleId, setNewLessonModuleId] = useState(course.modules?.[0]?.id || '');
  const [newLessonTitle, setNewLessonTitle] = useState('');

  const [lessonQuery, setLessonQuery] = useState('');

  const { filteredModules, totalMatchingLessons } = filterCourseLessons(course.modules, lessonQuery);

  useEffect(() => {
    const target = findLesson(initialLessonId);
    if (target) setSelectedLesson(target);
  }, [initialLessonId]);

  useEffect(() => {
    if (selectedLesson) {
      const refreshed = course.modules?.flatMap((m) => m.lessons || []).find((l) => l.id === selectedLesson.id);
      if (refreshed) {
        setSelectedLesson(refreshed);
      } else {
        setSelectedLesson(course.modules?.[0]?.lessons?.[0] || null);
      }
    }
  }, [course]);

  const handleToggleLessonCompletion = async (lessonId: string, completed: boolean) => {
    try {
      await dao.toggleLessonCompleted(lessonId, completed);
      onRefresh();
      if (selectedLesson && selectedLesson.id === lessonId) {
        setSelectedLesson((prev) => (prev ? { ...prev, is_completed: completed } : null));
      }
      setFeedbackMsg({
        type: 'success',
        text: completed ? t('courseDetail.lessonCompleted') : t('courseDetail.lessonPending')
      });
    } catch {
      setFeedbackMsg({ type: 'error', text: t('courseDetail.lessonToggleFail') });
    }
  };

  const handleToggleModuleLessons = async (moduleId: string, completed: boolean) => {
    try {
      await dao.toggleModuleLessonsCompleted(moduleId, completed);
      onRefresh();
      setFeedbackMsg({
        type: 'success',
        text: completed ? t('courseDetail.moduleAllDone') : t('courseDetail.moduleAllPending')
      });
    } catch {
      setFeedbackMsg({ type: 'error', text: t('courseDetail.moduleToggleFail') });
    }
  };

  useEffect(() => {
    if (!newLessonModuleId && course.modules?.[0]?.id) setNewLessonModuleId(course.modules[0].id);
  }, [course.modules, newLessonModuleId]);

  // Continue course: deterministic next lesson (first incomplete by order)
  const loadNextLesson = useCallback(async () => {
    try {
      const next = await dao.getNextLessonForCourse(course.id);
      if (next) {
        setNextLesson({
          id: next.lesson.id,
          title: next.lesson.title,
          moduleTitle: next.moduleTitle,
          allCompleted: next.allCompleted
        });
      } else {
        setNextLesson(null);
      }
    } catch {
      setNextLesson(null);
    }
  }, [course.id]);

  useEffect(() => {
    loadNextLesson();
  }, [loadNextLesson, course]);

  useEffect(() => {
    return () => {
      platformAdapter.revokeAllMediaUrls();
    };
  }, [course.id]);

  const handleCreateModule = async () => {
    setFeedbackMsg(null);
    const res = await dao.createModule({ courseId: course.id, title: newModuleTitle });
    if (!res.success) {
      setFeedbackMsg({ type: 'error', text: res.error || t('courseDetail.moduleCreateFail') });
      return;
    }
    setNewModuleTitle('');
    setFeedbackMsg({ type: 'success', text: t('courseDetail.moduleCreated') });
    onRefresh();
  };

  const handleCreateLesson = async () => {
    setFeedbackMsg(null);
    const res = await dao.createLesson({ moduleId: newLessonModuleId, title: newLessonTitle });
    if (!res.success) {
      setFeedbackMsg({ type: 'error', text: res.error || t('courseDetail.lessonCreateFail') });
      return;
    }
    setNewLessonTitle('');
    setFeedbackMsg({ type: 'success', text: t('courseDetail.lessonCreated') });
    onRefresh();
    if (res.id)
      setSelectedLesson({
        id: res.id,
        module_id: newLessonModuleId,
        title: newLessonTitle.trim(),
        order_index: 0,
        duration_minutes: 0,
        lesson_type: 'VIDEO',
        is_completed: false
      });
  };

  const handleMoveLesson = async (lessonId: string, direction: 'up' | 'down') => {
    const res = await dao.moveLesson(lessonId, direction);
    if (!res.success && res.error) setFeedbackMsg({ type: 'error', text: res.error });
    onRefresh();
  };

  const handleSelectLesson = (lessonId: string) => {
    const lesson = findLesson(lessonId);
    if (lesson) setSelectedLesson(lesson);
  };

  const handleDeleteLesson = (lessonId: string, label: string) => {
    setPendingConfirm({ action: 'delete-lesson', targetId: lessonId, label });
  };

  const handleDeleteModule = (moduleId: string, label: string) => {
    setPendingConfirm({ action: 'delete-module', targetId: moduleId, label });
  };

  const handleDeleteCourse = async () => {
    // Measure the blast radius first: the confirm dialog warns with the
    // exact number of flashcards (with their SM-2 progress) that deleting
    // the course destroys.
    const impact = await dao.getCourseDeletionImpact(course.id);
    setPendingConfirm({
      action: 'delete-course',
      targetId: course.id,
      label: course.title,
      impact: { flashcards: impact.flashcards }
    });
  };

  const executePendingConfirm = async () => {
    const target = pendingConfirm;
    setPendingConfirm(null);
    if (!target) return;
    if (target.action === 'delete-course') {
      await dao.deleteCourse(target.targetId);
      onRefresh();
      onBack();
      return;
    }
    if (target.action === 'delete-module') await dao.deleteModule(target.targetId);
    else await dao.deleteLesson(target.targetId);
    onRefresh();
  };

  const FIELD_CLS =
    'h-auto rounded-lg border-line bg-canvas px-2.5 py-2 text-body shadow-none placeholder:text-faint focus-visible:border-accent/50 focus-visible:ring-0 md:text-body dark:bg-canvas';

  // Course-scoped "Mountain": the SAME view as the dashboard, but with the real
  // modules as milestones. If the course has no modules with lessons, [] is
  // returned and the view keeps its generic milestones instead of inventing stages.
  const courseStages = deriveStagesFromModules(course.modules || []);
  const coursePercentValue = course.total_lessons ? ((course.completed_lessons || 0) / course.total_lessons) * 100 : 0;

  return (
    <div className="animate-fade-in space-y-6">
      <button
        onClick={onBack}
        className="flex items-center gap-2 text-meta font-medium text-muted transition-colors hover:text-ink"
      >
        <ArrowLeft size={15} aria-hidden="true" /> Volver a la Biblioteca
      </button>

      <header className="border-b border-line pb-5">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0">
            <Badge tone="accent">{course.category}</Badge>
            <h1 className="type-display mt-2 text-ink">{course.title}</h1>
            <p className="type-secondary mt-1">Instructor: {course.instructor || 'No indicado'}</p>
            <div className="mt-3 flex flex-wrap items-center gap-4">
              <span className="flex items-center gap-1.5 text-meta text-muted">
                <Clock size={13} aria-hidden="true" /> {course.total_duration_minutes} min
              </span>
              <span className="flex items-center gap-1.5 text-meta text-muted">
                <CheckCircle size={13} className="text-success" aria-hidden="true" />
                {course.completed_lessons}/{course.total_lessons} lecciones
              </span>
              {platformAdapter.getMountedDirectoryName() !== null && (
                <span className="flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-meta text-muted">
                  <FolderCheck size={13} aria-hidden="true" /> Carpeta: {platformAdapter.getMountedDirectoryName()}
                </span>
              )}
            </div>
            <Progress
              value={resolveProgress(coursePercentValue).percent}
              aria-label={`Progreso del curso ${course.title}`}
              className="mt-3 h-1.5 max-w-xs"
            />
          </div>

          {/* Study actions reusing the existing flow */}
          <div className="flex flex-wrap items-center gap-2 md:justify-end">
            <Button
              size="sm"
              variant="solid"
              className="min-h-[44px]"
              onClick={() => onStudyResource?.(course.id, 'mixed')}
            >
              <Play size={13} aria-hidden="true" /> Estudiar
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="min-h-[44px]"
              onClick={() => onStudyResource?.(course.id, 'flashcards')}
            >
              <Brain size={13} aria-hidden="true" /> Repasar
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="min-h-[44px]"
              onClick={() => onStudyResource?.(course.id, 'practice')}
            >
              <ListChecks size={13} aria-hidden="true" /> Practicar
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="min-h-[44px]"
              onClick={() => onExplainResource?.(course.id, course.title)}
            >
              <Sparkles size={13} aria-hidden="true" /> Explicar
            </Button>
            <Button
              size="sm"
              variant="danger"
              className="min-h-[44px]"
              onClick={handleDeleteCourse}
              aria-label={`Eliminar curso ${course.title}`}
            >
              <Trash2 size={13} aria-hidden="true" /> Eliminar curso
            </Button>
          </div>
        </div>
      </header>

      {/* Continue course (deterministic) */}
      {nextLesson && (
        <div className="flex flex-col gap-3 rounded-xl border border-accent/30 bg-accent-soft/60 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="type-item text-ink">
              {nextLesson.allCompleted ? t('courseDetail.courseDone') : t('courseDetail.continue')}
            </p>
            <p className="type-meta mt-0.5 truncate">
              {nextLesson.moduleTitle} › {nextLesson.title}
            </p>
          </div>
          <Button
            size="sm"
            variant="solid"
            className="min-h-[44px] w-full sm:w-auto"
            onClick={() => handleSelectLesson(nextLesson.id)}
          >
            <ArrowRight size={13} aria-hidden="true" /> Continuar
          </Button>
        </div>
      )}

      {feedbackMsg && (
        <Alert tone={feedbackMsg.type === 'success' ? 'success' : 'error'}>
          {feedbackMsg.type === 'success' ? (
            <CheckCircle size={14} className="shrink-0" aria-hidden="true" />
          ) : (
            <AlertCircle size={14} className="shrink-0" aria-hidden="true" />
          )}
          <span>{feedbackMsg.text}</span>
        </Alert>
      )}

      {(course.total_lessons || 0) > 0 && (
        <MountainProgress
          title="Tu recorrido en este curso"
          subtitle={t('courseDetail.progressSubtitle')}
          scopeLabel={`el curso ${course.title}`}
          progress={coursePercentValue}
          stages={courseStages}
          className="max-w-2xl"
        />
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Study plan (left context) */}
        <aside className="lg:col-span-3" aria-label="Plan de estudio">
          <div className="max-h-[480px] space-y-4 overflow-y-auto rounded-xl border border-line bg-surface p-4 shadow-card lg:max-h-[760px]">
            <h2 className="type-micro">Plan de estudio</h2>

            <div className="space-y-1.5">
              <SearchInput
                label="Buscar lecciones"
                placeholder={t('courseDetail.searchLessonPlaceholder')}
                value={lessonQuery}
                onChange={setLessonQuery}
                className="w-full"
              />
              {lessonQuery.trim() && (
                <div className="flex items-center justify-between px-1 text-meta text-muted">
                  <span>
                    Coincidencias: <strong className="text-ink">{totalMatchingLessons}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => setLessonQuery('')}
                    className="min-h-[28px] py-1 underline text-faint hover:text-ink"
                  >
                    Limpiar
                  </button>
                </div>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <Label htmlFor="new-module-title" className="sr-only">
                Título del nuevo módulo
              </Label>
              <Input
                id="new-module-title"
                type="text"
                value={newModuleTitle}
                onChange={(e) => setNewModuleTitle(e.target.value)}
                placeholder={t('courseDetail.newModulePlaceholder')}
                aria-label={t('courseDetail.newModuleTitleLabel')}
                className={cn(FIELD_CLS, 'min-w-0 flex-1')}
              />
              <button
                onClick={handleCreateModule}
                disabled={!newModuleTitle.trim()}
                className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg bg-accent p-2 text-on-accent transition hover:opacity-90 disabled:pointer-events-none disabled:bg-line disabled:text-muted"
                title={t('courseDetail.createModule')}
                aria-label={t('courseDetail.createModule')}
              >
                <Plus size={14} aria-hidden="true" />
              </button>
            </div>

            {filteredModules.length === 0 ? (
              <p className="type-meta px-1 text-muted">
                {course.modules?.length === 0 ? t('courseDetail.noModules') : t('courseDetail.noLessonMatches')}
              </p>
            ) : (
              filteredModules.map((mod) => (
                <div key={mod.id} className="space-y-2">
                  <div className="flex items-center justify-between px-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <h4 className="text-meta font-semibold text-ink truncate">{mod.title}</h4>
                      {mod.lessons && mod.lessons.length > 0 && (
                        <span className="text-micro font-medium text-muted">
                          ({mod.lessons.filter((l) => l.is_completed).length}/{mod.lessons.length})
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {mod.lessons && mod.lessons.length > 0 && (
                        <button
                          type="button"
                          onClick={() => handleToggleModuleLessons(mod.id, !mod.lessons?.every((l) => l.is_completed))}
                          className="flex min-h-[32px] min-w-[32px] items-center justify-center p-1.5 text-faint hover:text-accent text-micro transition-colors cursor-pointer"
                          title={
                            mod.lessons.every((l) => l.is_completed)
                              ? t('courseDetail.markModulePending')
                              : t('courseDetail.markModuleDone')
                          }
                          aria-label={`Marcar todas las lecciones del módulo ${mod.title} como ${mod.lessons.every((l) => l.is_completed) ? 'pendientes' : 'completadas'}`}
                        >
                          {mod.lessons.every((l) => l.is_completed) ? (
                            <CheckCircle size={13} className="text-success" aria-hidden="true" />
                          ) : (
                            <Check size={13} aria-hidden="true" />
                          )}
                        </button>
                      )}
                      <button
                        onClick={() => handleDeleteModule(mod.id, mod.title)}
                        className="flex min-h-[32px] min-w-[32px] items-center justify-center p-1.5 text-faint transition-colors hover:text-error cursor-pointer"
                        title={t('courseDetail.deleteModule')}
                        aria-label={`Eliminar módulo ${mod.title}`}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1">
                    {mod.lessons?.map((les) => {
                      const isSelected = selectedLesson?.id === les.id;
                      return (
                        // Lesson row: NON-interactive container with independent
                        // controls (select, complete, move, delete). Nesting
                        // interactive controls is invalid HTML and breaks focus,
                        // keyboard, and screen readers.
                        <div
                          key={les.id}
                          aria-current={isSelected ? 'true' : undefined}
                          className={cn(
                            'group flex w-full items-center justify-between rounded-lg border p-2.5 text-left text-meta transition-colors duration-fast',
                            isSelected
                              ? 'border-accent/40 bg-accent-soft font-semibold text-ink'
                              : 'border-transparent text-muted hover:bg-canvas'
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            {/* prettier-ignore */}
                            <button
                              type="button"
                              onClick={() => {
                                handleToggleLessonCompletion(les.id, !les.is_completed);
                              }}
                              aria-pressed={les.is_completed}
                              aria-label={les.is_completed ? `Lección «${les.title}» completada. Marcar como pendiente` : `Marcar lección «${les.title}» como completada`}
                              title={les.is_completed ? 'Marcar como pendiente' : 'Marcar como completada'}
                              className="rounded p-1.5 text-faint hover:text-success transition-colors cursor-pointer"
                            >
                              {les.is_completed ? (
                                <CheckCircle size={15} className="shrink-0 text-success" aria-hidden="true" />
                              ) : (
                                <Circle size={15} className="shrink-0 text-faint hover:text-success" aria-hidden="true" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSelectLesson(les.id)}
                              className="truncate rounded text-left hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
                              title={`Abrir la lección ${les.title}`}
                            >
                              {les.title}
                            </button>
                          </span>
                          <span className="ml-2 flex shrink-0 items-center gap-1">
                            <span className="text-micro">{les.duration_minutes}m</span>
                            <button
                              type="button"
                              onClick={() => handleMoveLesson(les.id, 'up')}
                              className="flex min-h-[32px] min-w-[32px] items-center justify-center p-1.5 text-faint opacity-100 transition hover:text-accent focus-visible:opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100"
                              title="Mover arriba"
                              aria-label={`Mover la lección ${les.title} hacia arriba`}
                            >
                              <ArrowUp size={11} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveLesson(les.id, 'down')}
                              className="flex min-h-[32px] min-w-[32px] items-center justify-center p-1.5 text-faint opacity-100 transition hover:text-accent focus-visible:opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100"
                              title="Mover abajo"
                              aria-label={`Mover la lección ${les.title} hacia abajo`}
                            >
                              <ArrowDown size={11} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteLesson(les.id, les.title)}
                              className="flex min-h-[32px] min-w-[32px] items-center justify-center p-1.5 text-faint opacity-100 transition hover:text-error focus-visible:opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100"
                              title={t('courseDetail.deleteLesson')}
                              aria-label={`Eliminar lección ${les.title}`}
                            >
                              <Trash2 size={11} aria-hidden="true" />
                            </button>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}

            {(course.modules || []).length > 0 && (
              <div className="space-y-2 border-t border-line pt-3">
                <span className="type-micro flex items-center gap-1">
                  <Layers size={11} aria-hidden="true" /> Nueva lección
                </span>
                <Label htmlFor="new-lesson-module" className="sr-only">
                  Módulo de la nueva lección
                </Label>
                <Select value={newLessonModuleId} onValueChange={setNewLessonModuleId}>
                  <SelectTrigger
                    id="new-lesson-module"
                    aria-label={t('courseDetail.newLessonModuleLabel')}
                    className="w-full rounded-lg border-line bg-canvas text-meta shadow-none dark:bg-canvas"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {(course.modules || []).map((m) => (
                        <SelectItem key={m.id} value={m.id}>
                          {m.title}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="new-lesson-title" className="sr-only">
                    Título de la nueva lección
                  </Label>
                  <Input
                    id="new-lesson-title"
                    type="text"
                    value={newLessonTitle}
                    onChange={(e) => setNewLessonTitle(e.target.value)}
                    placeholder={t('courseDetail.lessonTitlePlaceholder')}
                    aria-label={t('courseDetail.newLessonTitleLabel')}
                    className={cn(FIELD_CLS, 'min-w-0 flex-1')}
                  />
                  <button
                    onClick={handleCreateLesson}
                    disabled={!newLessonTitle.trim()}
                    className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg bg-accent p-2 text-on-accent transition hover:opacity-90 disabled:pointer-events-none disabled:bg-line disabled:text-muted"
                    title={t('courseDetail.createLesson')}
                    aria-label={t('courseDetail.createLesson')}
                  >
                    <Plus size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </aside>

        {/* Lesson workspace (center) */}
        <div className="lg:col-span-9">
          {selectedLesson ? (
            <LessonWorkspace
              key={selectedLesson.id}
              courseId={course.id}
              lesson={selectedLesson}
              moduleTitle={findModuleTitle(selectedLesson.id)}
              onRefresh={onRefresh}
              onSelectLesson={handleSelectLesson}
              onMoveLesson={handleMoveLesson}
              onStudyLesson={(id, mode) => onStudyLesson?.(id, mode)}
              onStudyResource={(rid, mode) => onStudyResource?.(rid, mode)}
              onExplainResource={(rid, label, lid) => onExplainResource?.(rid, label, lid)}
              onOpenNote={(id) => onOpenNote?.(id)}
              onOpenResource={(id) => onOpenResource?.(id)}
              onOpenConcept={(id) => onOpenConcept?.(id)}
            />
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <BookOpen size={32} aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>{t('courseDetail.emptyTitle')}</EmptyTitle>
                <EmptyDescription>{t('courseDetail.emptyHint')}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </div>
      </div>

      {/* Accessible confirmation for destructive actions (replaces the native dialog) */}
      <ConfirmDialog
        isOpen={!!pendingConfirm}
        title={
          pendingConfirm
            ? describeDestructiveAction(pendingConfirm.action, pendingConfirm.label, effective, pendingConfirm.impact)
                .title
            : ''
        }
        consequence={
          pendingConfirm
            ? describeDestructiveAction(pendingConfirm.action, pendingConfirm.label, effective, pendingConfirm.impact)
                .consequence
            : ''
        }
        confirmLabel={
          pendingConfirm
            ? describeDestructiveAction(pendingConfirm.action, pendingConfirm.label, effective, pendingConfirm.impact)
                .confirmLabel
            : 'Eliminar'
        }
        onCancel={() => setPendingConfirm(null)}
        onConfirm={executePendingConfirm}
      />
    </div>
  );
};
