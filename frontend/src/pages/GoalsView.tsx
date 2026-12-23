import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CalendarClock,
  Check,
  Flag,
  GraduationCap,
  Pencil,
  Plus,
  RotateCcw,
  Target,
  Trash2,
  TriangleAlert,
  type LucideIcon
} from 'lucide-react';
import { dao } from '../db/dao.ts';
import { resolveLocalDay } from '../services/localDate.ts';
import {
  GOAL_KINDS,
  classifyGoalDeadline,
  goalDeadlineLabel,
  goalKindLabel,
  goalUnitLabel,
  normalizeGoalDate,
  summarizeGoals,
  validateGoalDraft,
  type GoalDeadlineState,
  type GoalProgress,
  type GoalUnit
} from '../services/goals.ts';
import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';
import { useLanguage } from '../hooks/useLanguage.ts';
import type { GoalKind, LearningGoal } from '../types/models.ts';
import { useGoalProgress } from '../hooks/useGoalProgress.ts';
import {
  Badge,
  Button,
  Card,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  cn,
  resolveProgress
} from '../components/ui/index.tsx';
import { Input } from '../components/ui/input.tsx';
import { Label } from '../components/ui/label.tsx';
import { Textarea } from '../components/ui/textarea.tsx';
import { Progress } from '../components/ui/progress.tsx';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../components/ui/select.tsx';
import { ConfirmDialog } from '../components/common/ConfirmDialog.tsx';

interface GoalsViewProps {
  goals: LearningGoal[];
  courses: import('../types/models.ts').Course[];
  books: import('../types/models.ts').Book[];
  practiceWork: import('../types/models.ts').PracticeWork[];
  onRefresh: () => Promise<void>;
  /** Goal selected when arriving from the palette, focus, or graph. */
  initialGoalId?: string | null;
  /** Global-refresh counter: a new value refetches the goal minutes. */
  refreshSignal?: unknown;
}

const KIND_ICONS: Partial<Record<GoalKind, LucideIcon>> = {
  course: GraduationCap,
  book: BookOpen,
  study_time: Flag
};

const DEADLINE_TONES: Record<GoalDeadlineState, 'neutral' | 'accent' | 'warning' | 'success'> = {
  completed: 'success',
  overdue: 'warning',
  due_soon: 'accent',
  upcoming: 'neutral',
  no_deadline: 'neutral'
};

/* Goal-kind options are built in-component (localized). */

/* The old INPUT_CLS metrics restored over shadcn Input/Select (same pattern
   as CourseCreationModal and DocumentImportModal in pass 2). */
const FIELD_CLS =
  'h-auto rounded-lg border-line bg-canvas px-3 py-2 text-body shadow-none placeholder:text-faint focus-visible:border-accent/50 focus-visible:ring-0 md:text-body dark:bg-canvas';
const SELECT_CLS = 'w-full rounded-lg border-line bg-canvas text-body shadow-none dark:bg-canvas';
const LABEL_CLS = 'type-micro text-micro text-muted';

/** Sentinel value for the resource Select: Radix rejects `value=""`, and the
 * empty option (no resource / whole library) must stay selectable to keep
 * parity with the native <select>. */
const RESOURCE_NONE = '__none__';

/** shadcn Progress under the house ProgressBar contract: the value comes
 * from resolveProgress (one source for the ARIA and visual values) and the
 * success tone paints the indicator once the target is reached. */
const GoalProgressBar: React.FC<{ percent: number | null; label: string; reachedTarget: boolean }> = ({
  percent,
  label,
  reachedTarget
}) => (
  <Progress
    value={resolveProgress(percent ?? 0).value}
    aria-label={label}
    className={cn('h-2', reachedTarget && '[&_[data-slot=progress-indicator]]:bg-success')}
  />
);

interface GoalDraftState {
  title: string;
  description: string;
  kind: GoalKind;
  resource_id: string;
  target_value: string;
  target_date: string;
}

const EMPTY_DRAFT: GoalDraftState = {
  title: '',
  description: '',
  kind: 'course',
  resource_id: '',
  target_value: '',
  target_date: ''
};

/** Honest measure label for a goal (never concatenates units). */
function progressLine(progress: GoalProgress, lang: LanguageCode = 'es'): string {
  if (!progress.measurable) return progress.basis;
  const current = progress.current ?? 0;
  const target = progress.target;
  if (target === null) return progress.basis;
  return translateKey(lang, 'goals.page.measureOf', {
    cur: current,
    target,
    unit: goalUnitLabel(progress.unit as GoalUnit, lang)
  });
}

/**
 * Goals view: personal planning tied to real data.
 *
 * The distinction underpinning the whole screen (and its tests):
 *  - MEASURED PROGRESS: derived on every read (bar + explicit basis).
 *  - TARGET / DATE: user-defined (separate chip).
 *  - STATE: active or completed, decided by the user (never automatic).
 */
export const GoalsView: React.FC<GoalsViewProps> = ({
  goals,
  courses,
  books,
  practiceWork,
  onRefresh,
  initialGoalId,
  refreshSignal
}) => {
  const { day: localDay } = resolveLocalDay();
  const { t, effective } = useLanguage();
  const progressByGoal = useGoalProgress(goals, courses, books, practiceWork, effective, refreshSignal);
  const kindOptions = GOAL_KINDS.map((kind) => ({ value: kind, label: goalKindLabel(kind, effective) }));

  const [isAdding, setIsAdding] = useState(false);
  const [draft, setDraft] = useState<GoalDraftState>(EMPTY_DRAFT);
  const [formError, setFormError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{
    title: string;
    description: string;
    target_date: string;
    target_value: string;
  }>({
    title: '',
    description: '',
    target_date: '',
    target_value: ''
  });
  const [pendingDelete, setPendingDelete] = useState<LearningGoal | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const selectedRef = useRef<HTMLLIElement | null>(null);

  const summary = useMemo(
    () => summarizeGoals(goals, (goal) => progressByGoal.get(goal.id) ?? fallbackProgress(effective), localDay),
    [goals, progressByGoal, localDay]
  );

  // Arriving from another view: the chosen goal stays visible and marked.
  useEffect(() => {
    if (!initialGoalId) return;
    selectedRef.current?.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  }, [initialGoalId]);

  const resourceOptions = useMemo(() => {
    const options = [
      ...courses.map((course) => ({ id: course.id, title: t('goals.page.coursePrefix', { title: course.title }) })),
      ...books.map((book) => ({ id: book.id, title: t('goals.page.bookPrefix', { title: book.title }) }))
    ];
    return options.sort((a, b) => a.title.localeCompare(b.title));
  }, [courses, books, t]);

  const needsResource = draft.kind === 'course' || draft.kind === 'book';
  const hasTargetValue = draft.kind === 'practice' || draft.kind === 'study_time';

  const handleCreate = async () => {
    const targetValue = hasTargetValue && draft.target_value.trim() !== '' ? Number(draft.target_value) : null;
    const validation = validateGoalDraft(
      {
        title: draft.title,
        description: draft.description,
        kind: draft.kind,
        resource_id: needsResource ? draft.resource_id : draft.resource_id || null,
        target_value: targetValue,
        target_date: draft.target_date || null
      },
      effective
    );
    if (!validation.ok) {
      setFormError(validation.error || t('goals.page.createFail'));
      return;
    }
    setFormError(null);
    try {
      await dao.createGoal({
        title: draft.title.trim(),
        description: draft.description.trim() || undefined,
        kind: draft.kind,
        resource_id: draft.resource_id || null,
        target_value: targetValue,
        target_date: normalizeGoalDate(draft.target_date)
      });
      setDraft(EMPTY_DRAFT);
      setIsAdding(false);
      await onRefresh();
    } catch {
      setFormError(t('goals.page.saveLocalFail'));
    }
  };

  const handleComplete = async (goal: LearningGoal) => {
    setActionError(null);
    try {
      await dao.updateGoal(goal.id, { status: 'completed' });
      await onRefresh();
    } catch {
      setActionError(t('goals.page.completeFail'));
    }
  };

  const handleReopen = async (goal: LearningGoal) => {
    setActionError(null);
    try {
      await dao.updateGoal(goal.id, { status: 'active' });
      await onRefresh();
    } catch {
      setActionError(t('goals.page.reopenFail'));
    }
  };

  const startEdit = (goal: LearningGoal) => {
    setEditingId(goal.id);
    setActionError(null);
    setEditDraft({
      title: goal.title,
      description: goal.description || '',
      target_date: normalizeGoalDate(goal.target_date) || '',
      target_value: typeof goal.target_value === 'number' ? String(goal.target_value) : ''
    });
  };

  const handleSaveEdit = async (goal: LearningGoal) => {
    if (!editDraft.title.trim()) {
      setActionError(t('goals.validate.title'));
      return;
    }
    const hasNumericTarget = goal.kind === 'practice' || goal.kind === 'study_time';
    const targetValue =
      hasNumericTarget && editDraft.target_value.trim() !== '' ? Number(editDraft.target_value) : null;
    const validation = validateGoalDraft(
      {
        title: editDraft.title,
        kind: goal.kind,
        resource_id: goal.resource_id,
        target_value: targetValue,
        target_date: editDraft.target_date || null
      },
      effective
    );
    if (!validation.ok) {
      setActionError(validation.error || t('goals.page.checkFallback'));
      return;
    }
    setActionError(null);
    try {
      await dao.updateGoal(goal.id, {
        title: editDraft.title.trim(),
        description: editDraft.description.trim() || undefined,
        target_date: normalizeGoalDate(editDraft.target_date) ?? undefined,
        target_value: targetValue ?? undefined
      });
      setEditingId(null);
      await onRefresh();
    } catch {
      setActionError(t('goals.page.saveFail'));
    }
  };

  const handleDelete = async () => {
    if (!pendingDelete) return;
    try {
      await dao.deleteGoal(pendingDelete.id);
      setPendingDelete(null);
      await onRefresh();
    } catch {
      setActionError(t('goals.page.deleteFail'));
      setPendingDelete(null);
    }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="type-display text-ink">{t('goals.page.title')}</h1>
          <p className="type-secondary mt-1">{t('goals.page.subtitle')}</p>
        </div>
        <Button
          variant="solid"
          className="min-h-[44px] w-full sm:w-auto"
          onClick={() => {
            setFormError(null);
            setIsAdding((value) => !value);
          }}
          aria-expanded={isAdding}
          aria-controls="goal-create-form"
        >
          <Plus size={15} aria-hidden="true" />
          {t('goals.page.newGoal')}
        </Button>
      </header>

      {/* Status summary: facts, not scores. */}
      <div className="flex flex-wrap gap-2" aria-label={t('goals.page.summaryLabel')}>
        <Badge tone="accent">{t('goals.page.active', { n: summary.active, s: summary.active === 1 ? '' : 's' })}</Badge>
        <Badge tone={summary.overdue > 0 ? 'warning' : 'neutral'}>
          {t('goals.page.overdue', { n: summary.overdue, s: summary.overdue === 1 ? '' : 's' })}
        </Badge>
        <Badge tone="neutral">{t('goals.page.dueSoon', { n: summary.dueSoon })}</Badge>
        <Badge tone={summary.readyToComplete > 0 ? 'success' : 'neutral'}>
          {t('goals.page.ready', { n: summary.readyToComplete, s: summary.readyToComplete === 1 ? '' : 's' })}
        </Badge>
        <Badge tone="neutral">
          {t('goals.page.done', { n: summary.completed, s: summary.completed === 1 ? '' : 's' })}
        </Badge>
      </div>

      {actionError && (
        <p role="alert" className="text-meta text-error">
          {actionError}
        </p>
      )}

      {isAdding && (
        <Card className="p-5">
          <div id="goal-create-form" className="space-y-3">
            <h2 className="type-section text-ink">{t('goals.page.newGoal')}</h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <Label htmlFor="goal-title" className={LABEL_CLS}>
                  {t('goals.page.titleLabel')}
                </Label>
                <Input
                  id="goal-title"
                  type="text"
                  value={draft.title}
                  onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
                  placeholder={t('goals.page.titlePh')}
                  className={FIELD_CLS}
                />
              </div>
              <div>
                <Label htmlFor="goal-kind" className={LABEL_CLS}>
                  {t('goals.page.kindLabel')}
                </Label>
                <Select
                  value={draft.kind}
                  onValueChange={(value) => setDraft((d) => ({ ...d, kind: value as GoalKind, resource_id: '' }))}
                >
                  <SelectTrigger id="goal-kind" className={SELECT_CLS}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {kindOptions.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
              {(needsResource || draft.kind === 'practice') && (
                <div>
                  <Label htmlFor="goal-resource" className={LABEL_CLS}>
                    {needsResource ? t('goals.page.resourceLabel') : t('goals.page.scopeLabel')}
                  </Label>
                  <Select
                    value={draft.resource_id || RESOURCE_NONE}
                    onValueChange={(value) =>
                      setDraft((d) => ({ ...d, resource_id: value === RESOURCE_NONE ? '' : value }))
                    }
                  >
                    <SelectTrigger id="goal-resource" className={SELECT_CLS}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value={RESOURCE_NONE}>
                          {needsResource ? t('goals.page.selectPh') : t('goals.page.allLibrary')}
                        </SelectItem>
                        {resourceOptions.map((option) => (
                          <SelectItem key={option.id} value={option.id}>
                            {option.title}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
              )}
              {hasTargetValue && (
                <div>
                  <Label htmlFor="goal-target" className={LABEL_CLS}>
                    {draft.kind === 'study_time' ? t('goals.page.targetMinutes') : t('goals.page.targetPieces')}
                  </Label>
                  <Input
                    id="goal-target"
                    type="number"
                    min={1}
                    value={draft.target_value}
                    onChange={(e) => setDraft((d) => ({ ...d, target_value: e.target.value }))}
                    placeholder={
                      draft.kind === 'study_time' ? t('goals.page.targetPhMinutes') : t('goals.page.targetPhPieces')
                    }
                    className={FIELD_CLS}
                  />
                </div>
              )}
              <div>
                <Label htmlFor="goal-due" className={LABEL_CLS}>
                  {t('goals.page.dueLabel')}
                </Label>
                <Input
                  id="goal-due"
                  type="date"
                  value={draft.target_date}
                  onChange={(e) => setDraft((d) => ({ ...d, target_date: e.target.value }))}
                  className={FIELD_CLS}
                />
              </div>
              <div className="sm:col-span-2">
                <Label htmlFor="goal-desc" className={LABEL_CLS}>
                  {t('goals.page.descLabel')}
                </Label>
                <Textarea
                  id="goal-desc"
                  value={draft.description}
                  onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                  rows={2}
                  className={cn(FIELD_CLS, 'field-sizing-fixed min-h-0')}
                />
              </div>
            </div>
            {formError && (
              <p role="alert" className="text-meta text-error">
                {formError}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="quiet"
                className="min-h-[44px]"
                onClick={() => {
                  setIsAdding(false);
                  setFormError(null);
                }}
              >
                {t('goals.page.cancel')}
              </Button>
              <Button variant="solid" className="min-h-[44px]" onClick={() => void handleCreate()}>
                {t('goals.page.create')}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {goals.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Target size={30} aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t('goals.page.emptyTitle')}</EmptyTitle>
            <EmptyDescription>{t('goals.page.emptyHint')}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" className="min-h-[44px]" onClick={() => setIsAdding(true)}>
              <Plus size={14} aria-hidden="true" /> {t('goals.page.firstGoal')}
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <ul className="space-y-3" aria-label={t('goals.page.listLabel')}>
          {goals.map((goal) => {
            const progress = progressByGoal.get(goal.id) ?? fallbackProgress(effective);
            const deadline = classifyGoalDeadline(goal, localDay);
            const isSelected = goal.id === initialGoalId;
            const isEditing = editingId === goal.id;
            const KindIcon = KIND_ICONS[goal.kind] ?? Target;
            const due = normalizeGoalDate(goal.target_date);

            return (
              <li
                key={goal.id}
                ref={isSelected ? selectedRef : undefined}
                aria-current={isSelected ? 'true' : undefined}
                className={cn(
                  'rounded-xl border bg-surface p-4 shadow-card sm:p-5',
                  isSelected ? 'border-accent/60' : 'border-line'
                )}
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <KindIcon size={15} className="shrink-0 text-accent" aria-hidden={true} />
                      <h2 className="type-title break-words text-ink">{goal.title}</h2>
                      <Badge tone={goal.status === 'completed' ? 'success' : 'accent'}>
                        {goal.status === 'completed' ? t('goals.deadline.completed') : t('palette.goalActive')}
                      </Badge>
                      <Badge tone={DEADLINE_TONES[deadline]}>
                        {deadline === 'no_deadline'
                          ? t('goals.page.noDate')
                          : deadline === 'completed'
                            ? goalDeadlineLabel('completed', effective)
                            : t('goals.page.dateLine', {
                                date: due ?? '-',
                                state: goalDeadlineLabel(deadline, effective)
                              })}
                      </Badge>
                      <Badge tone="neutral">{goalKindLabel(goal.kind, effective)}</Badge>
                    </div>

                    {goal.description && <p className="type-meta mt-1.5 break-words text-muted">{goal.description}</p>}

                    {/* MEASURED PROGRESS: kept separate from target and state. */}
                    <div className="mt-3 space-y-1.5">
                      {progress.measurable ? (
                        <>
                          <GoalProgressBar
                            percent={progress.percent}
                            label={t('goals.page.progressSr', {
                              title: goal.title,
                              line: progressLine(progress, effective)
                            })}
                            reachedTarget={progress.reachedTarget}
                          />
                          <div className="flex flex-wrap items-center gap-2 text-meta">
                            <strong className="text-ink font-mono">{progress.percent}%</strong>
                            <span className="text-muted">{progressLine(progress, effective)}</span>
                          </div>
                        </>
                      ) : (
                        <p className="flex items-start gap-1.5 text-meta text-muted">
                          <TriangleAlert size={13} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
                          <span>
                            {progress.missingResource
                              ? t('goals.page.missingHint', { basis: progress.basis })
                              : progress.basis}
                          </span>
                        </p>
                      )}
                      {/* Measurement BASIS: states WHAT is measured, so nothing stays opaque. */}
                      {progress.measurable && <p className="text-micro text-faint">{progress.basis}</p>}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {goal.status === 'active' ? (
                      <Button
                        size="sm"
                        variant={progress.reachedTarget ? 'solid' : 'outline'}
                        className="min-h-[44px]"
                        onClick={() => void handleComplete(goal)}
                        title={t('goals.page.completeTitle')}
                      >
                        <Check size={13} aria-hidden="true" /> {t('goals.page.completeBtn')}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        className="min-h-[44px]"
                        onClick={() => void handleReopen(goal)}
                        title={t('goals.page.reopenTitle')}
                      >
                        <RotateCcw size={13} aria-hidden="true" /> {t('goals.page.reopenBtn')}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="quiet"
                      className="min-h-[44px]"
                      onClick={() => (isEditing ? setEditingId(null) : startEdit(goal))}
                      aria-label={
                        isEditing
                          ? t('goals.page.cancelEditSr', { title: goal.title })
                          : t('goals.page.editSr', { title: goal.title })
                      }
                    >
                      <Pencil size={13} aria-hidden="true" />{' '}
                      {isEditing ? t('goals.page.cancel') : t('goals.page.editBtn')}
                    </Button>
                    <button
                      type="button"
                      onClick={() => setPendingDelete(goal)}
                      aria-label={t('goals.page.deleteSr', { title: goal.title })}
                      title={t('goals.page.deleteTitle')}
                      className="flex h-11 w-11 items-center justify-center rounded-lg text-faint transition hover:text-error"
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {isEditing && (
                  <div className="mt-3 space-y-2 rounded-lg border border-line bg-canvas p-3">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <div className="sm:col-span-3">
                        <Label htmlFor="goal-edit-title" className={LABEL_CLS}>
                          {t('goals.page.titleLabel')}
                        </Label>
                        <Input
                          id="goal-edit-title"
                          type="text"
                          value={editDraft.title}
                          onChange={(e) => setEditDraft((d) => ({ ...d, title: e.target.value }))}
                          className={FIELD_CLS}
                        />
                      </div>
                      <div>
                        <Label htmlFor="goal-edit-due" className={LABEL_CLS}>
                          {t('goals.page.editDue')}
                        </Label>
                        <Input
                          id="goal-edit-due"
                          type="date"
                          value={editDraft.target_date}
                          onChange={(e) => setEditDraft((d) => ({ ...d, target_date: e.target.value }))}
                          className={FIELD_CLS}
                        />
                      </div>
                      {(goal.kind === 'practice' || goal.kind === 'study_time') && (
                        <div>
                          <Label htmlFor="goal-edit-target" className={LABEL_CLS}>
                            {goal.kind === 'study_time' ? t('goals.page.targetMinutes') : t('goals.page.editPieces')}
                          </Label>
                          <Input
                            id="goal-edit-target"
                            type="number"
                            min={1}
                            value={editDraft.target_value}
                            onChange={(e) => setEditDraft((d) => ({ ...d, target_value: e.target.value }))}
                            className={FIELD_CLS}
                          />
                        </div>
                      )}
                      <div className="sm:col-span-3">
                        <Label htmlFor="goal-edit-desc" className={LABEL_CLS}>
                          {t('goals.page.editDesc')}
                        </Label>
                        <Textarea
                          id="goal-edit-desc"
                          rows={2}
                          value={editDraft.description}
                          onChange={(e) => setEditDraft((d) => ({ ...d, description: e.target.value }))}
                          className={cn(FIELD_CLS, 'field-sizing-fixed min-h-0')}
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button size="sm" variant="quiet" className="min-h-[44px]" onClick={() => setEditingId(null)}>
                        {t('goals.page.cancel')}
                      </Button>
                      <Button
                        size="sm"
                        variant="solid"
                        className="min-h-[44px]"
                        onClick={() => void handleSaveEdit(goal)}
                      >
                        {t('goals.page.save')}
                      </Button>
                    </div>
                  </div>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-2.5 text-micro text-faint">
                  <CalendarClock size={12} aria-hidden="true" />
                  <span>{t('goals.page.created', { date: goal.created_at ? goal.created_at.slice(0, 10) : '-' })}</span>
                  <span aria-hidden="true">·</span>
                  <span>{t('goals.page.updated', { date: goal.updated_at ? goal.updated_at.slice(0, 10) : '-' })}</span>
                  {goal.completed_at && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{t('goals.page.doneOn', { date: goal.completed_at.slice(0, 10) })}</span>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        isOpen={pendingDelete !== null}
        title={t('goals.page.deleteTitle')}
        consequence={pendingDelete ? t('goals.page.deleteConfirm', { title: pendingDelete.title }) : ''}
        confirmLabel={t('goals.page.confirmDelete')}
        tone="danger"
        onConfirm={handleDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
};

/** Neutral progress for not-yet-computed goals (never invents a percent). */
function fallbackProgress(lang: LanguageCode = 'es'): GoalProgress {
  return {
    measurable: false,
    current: null,
    target: null,
    percent: null,
    unit: 'none',
    basis: translateKey(lang, 'goals.page.calcProgress'),
    missingResource: false,
    reachedTarget: false
  };
}
