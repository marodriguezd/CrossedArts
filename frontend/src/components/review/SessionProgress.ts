import { createElement } from 'react';
import { Progress as ProgressPrimitive } from 'radix-ui';

import { cn } from '../../lib/utils.ts';
import { resolveProgress } from '../ui/primitives.ts';

/** `data-slot` as a spread: an object literal passed to `createElement` is
 * excess-property-checked against the Radix prop types, which do not declare
 * `data-*` (JSX in `ui/progress.tsx` gets them for free). Same helper as
 * `ui/drawer.ts` and `dashboard/GalleryProgress.ts`. */
const slot = (name: string): { 'data-slot': string } => ({ 'data-slot': name });

export interface SessionProgressProps {
  /** Current item on the count scale (1-based in the session). */
  value: number;
  /** Total items. */
  max: number;
  /** Accessible label. Required: a nameless progress bar is mute for a screen reader. */
  label: string;
  /** The count as announced («Ítem 2 de 5»): the same string the surface renders
   * visibly, so what is heard and what is seen are one text from one source. */
  valueText: string;
  className?: string;
}

/**
 * The review session's progress bar — the homegrown `ProgressBar`'s last use,
 * restated on the Radix Progress root (the `GalleryProgress.ts` pattern: a
 * `.ts` module with `createElement`, because the test runner cannot import
 * `.tsx` and the guardrail mounts THIS component). It did not migrate with
 * the percent pattern of the other bars because the session announces
 * COUNTS, not percents — and the Radix root honours that contract: given
 * `value`/`max` on the count scale it renders `aria-valuenow`/
 * `aria-valuemax` on that same scale, and `getValueLabel` replaces its
 * default percent `aria-valuetext` with the count text. The announced value
 * and the visual fill still derive from ONE clamped source
 * (`resolveProgress`), exactly as the homegrown bar guaranteed. Classes
 * mirror `ui/progress.tsx` (track `bg-line`, indicator `bg-primary` — the
 * house accent through the semantic layer) with the `h-1.5` height the
 * homegrown bar had.
 */
export function SessionProgress({ value, max, label, valueText, className }: SessionProgressProps) {
  const progress = resolveProgress(value, max);
  return createElement(
    ProgressPrimitive.Root,
    {
      ...slot('progress'),
      value: progress.value,
      max: progress.max,
      getValueLabel: () => valueText,
      'aria-label': label,
      className: cn('relative h-1.5 w-full overflow-hidden rounded-full bg-line', className)
    },
    createElement(ProgressPrimitive.Indicator, {
      ...slot('progress-indicator'),
      className: 'h-full w-full flex-1 bg-primary transition-all',
      style: { transform: `translateX(-${100 - progress.percent}%)` }
    })
  );
}
