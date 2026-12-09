import { createElement, type ReactNode } from 'react';
import { type ClassValue } from 'clsx';
import clsx from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const customTwMerge = extendTailwindMerge({
  extend: {
    theme: {
      color: [
        'canvas',
        'surface',
        'raised',
        'line',
        'line-strong',
        'ink',
        'muted',
        'faint',
        'accent',
        'accent-soft',
        'on-accent',
        'success',
        'success-soft',
        'warning',
        'warning-soft',
        'error',
        'error-soft',
        'info',
        'info-soft',
        'focus',
      ],
    },
    classGroups: {
      'font-size': [{ text: ['display', 'title', 'section', 'item', 'body', 'secondary', 'meta', 'micro'] }],
      shadow: [{ shadow: ['card', 'pop', 'header'] }],
      duration: [{ duration: ['fast', 'base'] }],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return customTwMerge(clsx(inputs));
}

export interface ProgressBarProps {
  value: number;
  max?: number;
  /** Accessible label. Required: a nameless progress bar is mute for a screen reader. */
  label: string;
  className?: string;
  tone?: 'accent' | 'success';
}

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

export function ProgressBar({ value, max = 100, label, className, tone = 'accent' }: ProgressBarProps) {
  const progress = resolveProgress(value, max);
  return createElement(
    'div',
    {
      role: 'progressbar',
      'aria-valuenow': progress.value,
      'aria-valuemin': 0,
      'aria-valuemax': progress.max,
      'aria-label': label,
      className: cn('h-1.5 w-full overflow-hidden rounded-full bg-line', className)
    },
    createElement('div', {
      className: cn(
        'h-full rounded-full transition-[width] duration-base',
        tone === 'success' ? 'bg-success' : 'bg-accent'
      ),
      style: { width: `${progress.percent}%` }
    })
  );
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
