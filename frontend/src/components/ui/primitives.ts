import { createElement, type ReactNode } from 'react';
import { cn } from '../../lib/utils.ts';

export { cn } from '../../lib/utils.ts';

export interface ResolvedProgress {
  /** ARIA-announced value, already clamped to [0, max]. */
  value: number;
  /** Effective maximum (> 0). */
  max: number;
  /** Rounded visual percent, derived from the SAME clamped value. */
  percent: number;
}

/** Both the visual value and the ARIA value derive from ONE clamped source: previously
 * aria-valuenow got the raw value while the width was clamped, announcing contradictions. */
export function resolveProgress(value: number, max: number = 100): ResolvedProgress {
  const safeMax = Number.isFinite(max) && max > 0 ? max : 100;
  const safeValue = Number.isFinite(value) ? value : 0;
  const clamped = Math.min(safeMax, Math.max(0, safeValue));
  return {
    value: clamped,
    max: safeMax,
    percent: Math.min(100, Math.max(0, Math.round((clamped / safeMax) * 100)))
  };
}

export interface SectionHeadingProps {
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
  /** Heading id, so the surrounding section can be named with aria-labelledby: without
   * it the reference points at an element that does not exist. */
  id?: string;
}

/** Section heading in a .ts (createElement) because its id must be assertable on HTML
 * rendered by the test runner, which cannot import .tsx. */
export function SectionHeading({ title, description, action, className, id }: SectionHeadingProps) {
  return createElement(
    'div',
    { className: cn('mb-4 flex items-end justify-between gap-4', className) },
    createElement(
      'div',
      null,
      createElement('h2', { id, className: 'type-section text-ink' }, title),
      description ? createElement('p', { className: 'type-meta mt-0.5' }, description) : null
    ),
    action
  );
}

export interface KbdProps {
  /** Optional on purpose: reproduces React.FC semantics (children?: ReactNode). */
  children?: ReactNode;
  className?: string;
}

export function Kbd({ children, className }: KbdProps) {
  return createElement(
    'kbd',
    {
      className: cn(
        'inline-flex items-center justify-center rounded border border-line-strong bg-canvas px-1.5 py-0.5 font-mono text-micro font-semibold text-muted shadow-sm',
        className
      )
    },
    children
  );
}
