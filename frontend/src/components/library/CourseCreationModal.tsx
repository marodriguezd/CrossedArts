import React from 'react';
import { GraduationCap, X } from 'lucide-react';
import { Button } from '../ui/index.tsx';
import { Dialog, DialogClose, DialogContent } from '../ui/dialog.tsx';
import { Input } from '../ui/input.tsx';
import { Label } from '../ui/label.tsx';
import { Textarea } from '../ui/textarea.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

const LABEL_CLS = 'mb-1 text-meta text-ink';
const FIELD_CLS =
  'h-auto rounded-lg border-line bg-canvas px-3 py-2 text-body shadow-none placeholder:text-faint focus-visible:border-accent/50 focus-visible:ring-0 md:text-body dark:bg-canvas';

export interface CourseFormData {
  title: string;
  description: string;
  category: string;
  instructor: string;
}

export interface CourseCreationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
  form: CourseFormData;
  onChange: React.Dispatch<React.SetStateAction<CourseFormData>>;
  error: string | null;
}

export const CourseCreationModal: React.FC<CourseCreationModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
  form,
  onChange,
  error
}) => {
  const { t } = useLanguage();

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-labelledby="create-course-title"
        className="max-h-[90vh] w-[calc(100%-2rem)] max-w-md gap-0 overflow-y-auto rounded-xl border-line bg-raised p-4 shadow-pop sm:max-w-md sm:p-6"
      >
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="flex items-center justify-between gap-2 border-b border-line pb-3">
            <h3 id="create-course-title" className="type-section flex min-w-0 items-center gap-2 text-ink">
              <GraduationCap size={17} className="shrink-0 text-accent" aria-hidden="true" /> Crear curso
            </h3>
            <DialogClose asChild>
              <button
                type="button"
                aria-label={t('library.closeDialog')}
                className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg p-2 text-faint hover:text-ink"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </DialogClose>
          </div>

          <div className="space-y-3">
            <div>
              <Label className={LABEL_CLS} htmlFor="course-title">
                Título
              </Label>
              <Input
                id="course-title"
                type="text"
                value={form.title}
                onChange={(e) => onChange((f) => ({ ...f, title: e.target.value }))}
                placeholder="Ej. Arquitectura de Sistemas"
                className={FIELD_CLS}
                required
              />
            </div>
            <div>
              <Label className={LABEL_CLS} htmlFor="course-desc">
                Descripción
              </Label>
              <Textarea
                id="course-desc"
                rows={3}
                value={form.description}
                onChange={(e) => onChange((f) => ({ ...f, description: e.target.value }))}
                className={`${FIELD_CLS} field-sizing-fixed min-h-0 resize-none`}
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label className={LABEL_CLS} htmlFor="course-category">
                  Categoría
                </Label>
                <Input
                  id="course-category"
                  type="text"
                  value={form.category}
                  onChange={(e) => onChange((f) => ({ ...f, category: e.target.value }))}
                  className={FIELD_CLS}
                />
              </div>
              <div>
                <Label className={LABEL_CLS} htmlFor="course-instructor">
                  Instructor
                </Label>
                <Input
                  id="course-instructor"
                  type="text"
                  value={form.instructor}
                  onChange={(e) => onChange((f) => ({ ...f, instructor: e.target.value }))}
                  className={FIELD_CLS}
                />
              </div>
            </div>
          </div>

          {error && (
            <div
              className="rounded-lg border border-error/30 bg-error-soft px-3 py-2 text-meta text-error"
              role="alert"
            >
              {error}
            </div>
          )}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="quiet" className="w-full sm:w-auto" onClick={onClose}>
              Cancelar
            </Button>
            <Button variant="solid" type="submit" className="min-h-[44px] w-full sm:w-auto">
              Crear curso
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};
