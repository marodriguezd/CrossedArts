import React from 'react';
import { GraduationCap, X } from 'lucide-react';
import { Button, cn, INPUT_CLS } from '../ui/index.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

const LABEL_CLS = 'block text-meta font-medium text-ink mb-1';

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
  error,
}) => {
  const { t } = useLanguage();

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-sm">
      <form
        onSubmit={onSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-course-title"
        className="max-h-[90vh] w-full max-w-md animate-fade-in space-y-4 overflow-y-auto rounded-xl border border-line bg-raised p-4 shadow-pop sm:p-6"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line pb-3">
          <h3 id="create-course-title" className="type-section flex min-w-0 items-center gap-2 text-ink">
            <GraduationCap size={17} className="shrink-0 text-accent" aria-hidden="true" /> Crear curso
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('library.closeDialog')}
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg p-2 text-faint hover:text-ink"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <label className={LABEL_CLS} htmlFor="course-title">
              Título
            </label>
            <input
              id="course-title"
              type="text"
              value={form.title}
              onChange={(e) => onChange((f) => ({ ...f, title: e.target.value }))}
              placeholder="Ej. Arquitectura de Sistemas"
              className={INPUT_CLS}
              required
            />
          </div>
          <div>
            <label className={LABEL_CLS} htmlFor="course-desc">
              Descripción
            </label>
            <textarea
              id="course-desc"
              rows={3}
              value={form.description}
              onChange={(e) => onChange((f) => ({ ...f, description: e.target.value }))}
              className={cn(INPUT_CLS, 'resize-none')}
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className={LABEL_CLS} htmlFor="course-category">
                Categoría
              </label>
              <input
                id="course-category"
                type="text"
                value={form.category}
                onChange={(e) => onChange((f) => ({ ...f, category: e.target.value }))}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS} htmlFor="course-instructor">
                Instructor
              </label>
              <input
                id="course-instructor"
                type="text"
                value={form.instructor}
                onChange={(e) => onChange((f) => ({ ...f, instructor: e.target.value }))}
                className={INPUT_CLS}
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
    </div>
  );
};
