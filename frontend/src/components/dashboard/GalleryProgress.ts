import { createElement } from 'react';
import { Progress as ProgressPrimitive } from 'radix-ui';

import { cn } from '../../lib/utils.ts';
import { resolveProgress } from '../ui/primitives.ts';

/** `data-slot` as a spread: an object literal passed to `createElement` is
 * excess-property-checked against the Radix prop types, which do not declare
 * `data-*` (JSX in `ui/progress.tsx` gets them for free). Same helper as
 * `ui/drawer.ts`. */
const slot = (name: string): { 'data-slot': string } => ({ 'data-slot': name });

export interface GalleryProgressProps {
  /** Raw progress on the 0–100 scale; clamped and rounded by `resolveProgress`. */
  value: number;
  /** Accessible label. Required: a nameless progress bar is mute for a screen reader. */
  label: string;
}

/**
 * The gallery card's progress bar: the shadcn Progress contract settled in
 * Dashboard/CourseDetail — the value is `resolveProgress(value).percent`
 * (one source for the ARIA value and the visual fill) and the label is the
 * root's `aria-label` — restated with `createElement` in a `.ts` module,
 * like `ui/drawer.ts`, because the test runner cannot import `.tsx`: the
 * guardrail (`dashboard_gallery` 27.19) mounts THIS component and asserts
 * the rendered contract. Classes mirror `ui/progress.tsx` exactly (track
 * `bg-line`, indicator `bg-primary` — the house accent through the semantic
 * layer), with the `h-1.5` height the homegrown `ProgressBar` had.
 */
export function GalleryProgress({ value, label }: GalleryProgressProps) {
  const percent = resolveProgress(value).percent;
  return createElement(
    ProgressPrimitive.Root,
    {
      ...slot('progress'),
      value: percent,
      'aria-label': label,
      className: cn('relative h-1.5 w-full overflow-hidden rounded-full bg-line')
    },
    createElement(ProgressPrimitive.Indicator, {
      ...slot('progress-indicator'),
      className: 'h-full w-full flex-1 bg-primary transition-all',
      style: { transform: `translateX(-${100 - percent}%)` }
    })
  );
}
