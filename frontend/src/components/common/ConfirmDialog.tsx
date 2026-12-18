import React, { useEffect, useId, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { isTopOverlay, pushOverlay, removeOverlay } from '../../services/overlayStack.ts';
import { Dialog, DialogContent } from '../ui/dialog.tsx';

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

/** The confirmation layer, restated for the overlay it renders with: above
 * every page dialog and below the command palette (layering contract 37.3b).
 * The content takes the same layer with `z-[60]` in its className below. */
const CONFIRM_OVERLAY_LAYER = 'fixed inset-0 z-[60]';

/**
 * Accessible reusable confirmation dialog for destructive actions, built on
 * the shadcn Dialog (Radix). Not a dialog framework: it only covers safe
 * confirmation.
 *
 * Accessibility:
 * - `role="dialog"` + `aria-modal` with title and consequence linked.
 * - Escape cancels, but only while this is the topmost overlay: a keypress
 *   meant for an overlay above (e.g. the command palette) must not cancel
 *   the confirmation underneath.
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
    return () => {
      removeOverlay('confirm-dialog');
    };
  }, [isOpen]);

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent
        overlayClassName={CONFIRM_OVERLAY_LAYER}
        showCloseButton={false}
        role="dialog"
        aria-modal={true}
        aria-labelledby={titleId}
        aria-describedby={descId}
        onEscapeKeyDown={(e) => {
          // Only the topmost overlay consumes Escape: the drawer underneath (or a
          // dialog) must survive a keypress meant for this confirmation.
          if (e.key === 'Escape' && !isTopOverlay('confirm-dialog')) {
            e.preventDefault();
          }
        }}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          cancelRef.current?.focus();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          previouslyFocused.current?.focus?.();
        }}
        className="z-[60] max-h-[90dvh] w-full max-w-md gap-0 space-y-4 overflow-y-auto rounded-xl border-line bg-raised p-5 shadow-pop sm:max-w-md"
      >
        <div className="flex items-start gap-3">
          <div
            className={`shrink-0 rounded-lg border p-2 ${tone === 'danger' ? 'border-error/30 bg-error-soft text-error' : 'border-accent/30 bg-accent-soft text-accent'}`}
          >
            <AlertTriangle size={18} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 id={titleId} className="type-section text-ink">
              {title}
            </h2>
            <p id={descId} className="mt-1.5 text-body leading-relaxed text-muted">
              {consequence}
            </p>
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
      </DialogContent>
    </Dialog>
  );
};
