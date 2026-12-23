import React from 'react';
import { Edit3, X, Save } from 'lucide-react';
import type { Lesson } from '../../types/models.ts';
import { MarkdownViewer } from '../common/MarkdownViewer.tsx';
import { Button, Empty, EmptyDescription, EmptyHeader, EmptyTitle, cn } from '../ui/index.tsx';
import { Input } from '../ui/input.tsx';
import { Label } from '../ui/label.tsx';
import { Textarea } from '../ui/textarea.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

const FIELD_CLS =
  'h-auto rounded-lg border-line bg-canvas px-3 py-2 text-body shadow-none placeholder:text-faint focus-visible:border-accent/50 focus-visible:ring-0 md:text-body dark:bg-canvas';

export interface LessonContentEditorProps {
  lesson: Lesson;
  isEditing: boolean;
  setIsEditing: (editing: boolean) => void;
  editForm: { title: string; content: string; durationMinutes: number };
  setEditForm: React.Dispatch<React.SetStateAction<{ title: string; content: string; durationMinutes: number }>>;
  isSaving: boolean;
  onSaveLesson: () => Promise<void>;
  onSeekTo: (seconds: number) => void;
}

export const LessonContentEditor: React.FC<LessonContentEditorProps> = ({
  lesson,
  isEditing,
  setIsEditing,
  editForm,
  setEditForm,
  isSaving,
  onSaveLesson,
  onSeekTo
}) => {
  const { t } = useLanguage();

  return (
    <section
      className="rounded-xl border border-line bg-surface p-5 shadow-card sm:p-7"
      aria-label={t('lessonWorkspace.contentSectionLabel')}
    >
      <div className="mb-4 flex items-center justify-between gap-3 border-b border-line pb-3">
        <h3 className="type-section text-ink">Contenido</h3>
        {!isEditing && (
          <Button
            size="sm"
            variant="quiet"
            onClick={() => setIsEditing(true)}
            aria-label={`Editar contenido de la lección ${lesson.title}`}
          >
            <Edit3 size={13} aria-hidden="true" /> Editar
          </Button>
        )}
      </div>

      {isEditing ? (
        <div className="space-y-3">
          <div>
            <Label className="sr-only" htmlFor="lesson-title-input">
              {t('lessonWorkspace.titleLabel')}
            </Label>
            <Input
              id="lesson-title-input"
              type="text"
              value={editForm.title}
              onChange={(e) => setEditForm((f) => ({ ...f, title: e.target.value }))}
              aria-label={t('lessonWorkspace.titleLabel')}
              className={FIELD_CLS}
            />
          </div>
          <div className="flex items-center gap-2">
            <Label className="text-meta text-muted" htmlFor="lesson-duration">
              Duración (min)
            </Label>
            <Input
              id="lesson-duration"
              type="number"
              min="0"
              value={editForm.durationMinutes}
              onChange={(e) => setEditForm((f) => ({ ...f, durationMinutes: parseInt(e.target.value, 10) || 0 }))}
              className="h-auto w-20 rounded-lg border-line bg-canvas px-2 py-1.5 text-right text-body shadow-none focus-visible:border-accent/50 focus-visible:ring-0 md:text-body dark:bg-canvas"
            />
          </div>
          <div>
            <Label className="sr-only" htmlFor="lesson-content-input">
              {t('lessonWorkspace.contentLabel')}
            </Label>
            <Textarea
              id="lesson-content-input"
              value={editForm.content}
              onChange={(e) => setEditForm((f) => ({ ...f, content: e.target.value }))}
              rows={12}
              aria-label={t('lessonWorkspace.contentLabel')}
              placeholder={t('lessonWorkspace.contentPlaceholder')}
              className={cn(FIELD_CLS, 'field-sizing-fixed min-h-56 resize-y font-mono text-secondary')}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="quiet" onClick={() => setIsEditing(false)}>
              <X size={13} aria-hidden="true" /> Cancelar
            </Button>
            <Button size="sm" variant="solid" onClick={() => void onSaveLesson()} disabled={isSaving}>
              <Save size={13} aria-hidden="true" /> {isSaving ? 'Guardando…' : 'Guardar'}
            </Button>
          </div>
        </div>
      ) : lesson.content && lesson.content.trim() ? (
        <MarkdownViewer content={lesson.content} onSeekTimestamp={(seconds) => onSeekTo(seconds)} />
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{t('lessonWorkspace.emptyContentTitle')}</EmptyTitle>
            <EmptyDescription>{t('lessonWorkspace.emptyContentHint')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </section>
  );
};
