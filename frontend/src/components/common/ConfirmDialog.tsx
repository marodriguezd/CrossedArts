import React, { useEffect, useId, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { isTopOverlay, pushOverlay, removeOverlay } from '../../services/overlayStack.ts';

interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  /** Explicit description of the action's consequence. */
  consequence: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'default';
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Accessible reusable confirmation dialog for destructive actions. Not a
 * dialog framework: it only covers safe confirmation.
 *
 * Accessibility:
 * - `role="dialog"` + `aria-modal` with title and consequence linked.
 * - Escape cancels.
 * - Initial focus goes to the Cancel button, so Enter never confirms by
 *   accident.
 * - On close, focus returns to the element that opened it.
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  title,
  consequence,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  tone = 'danger',
  onConfirm,
  onCancel
}) => {
  const titleId = useId();
  const descId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    previouslyFocused.current = (typeof document !== 'undefined' ? document.activeElement : null) as HTMLElement | null;

    pushOverlay('confirm-dialog');
    const onKeyDown = (e: KeyboardEvent) => {
      // Only the topmost overlay consumes Escape: the drawer underneath (or a
      // dialog) must survive a keypress meant for this confirmation.
      if (e.key === 'Escape' && isTopOverlay('confirm-dialog')) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    const focusTimer = setTimeout(() => cancelRef.current?.focus(), 20);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      removeOverlay('confirm-dialog');
      clearTimeout(focusTimer);
      previouslyFocused.current?.focus?.();
    };
  }, [isOpen, onCancel]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex animate-fade-in items-center justify-center bg-ink/40 p-4 backdrop-blur-sm"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        onClick={e => e.stopPropagation()}
        className="max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-xl border border-line bg-raised p-5 shadow-pop"
      >
        <div className="flex items-start gap-3">
          <div className={`shrink-0 rounded-lg border p-2 ${tone === 'danger' ? 'border-error/30 bg-error-soft text-error' : 'border-accent/30 bg-accent-soft text-accent'}`}>
            <AlertTriangle size={18} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 id={titleId} className="type-section text-ink">{title}</h2>
            <p id={descId} className="mt-1.5 text-body leading-relaxed text-muted">{consequence}</p>
          </div>
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-3">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className="h-9 min-h-[44px] rounded-lg border border-line-strong bg-surface px-4 text-secondary font-medium text-ink transition-colors hover:bg-accent-soft/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`h-9 min-h-[44px] rounded-lg px-4 text-secondary font-medium text-on-accent transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${tone === 'danger' ? 'bg-error hover:opacity-90' : 'bg-accent hover:opacity-90'}`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
