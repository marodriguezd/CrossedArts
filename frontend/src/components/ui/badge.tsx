import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'info' | 'error';

const BADGE_TONES: Record<BadgeTone, string> = {
  neutral: 'border-line bg-canvas text-muted',
  accent: 'border-accent/25 bg-accent-soft text-accent',
  success: 'border-success/25 bg-success-soft text-success',
  warning: 'border-warning/25 bg-warning-soft text-warning',
  info: 'border-info/25 bg-info-soft text-info',
  error: 'border-error/25 bg-error-soft text-error'
};

/** shadcn structure (cva) carrying the house tone record verbatim: same classes the
 * hand-rolled Badge produced, so every consumer keeps its exact rendering. */
const badgeVariants = cva('inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-meta font-medium', {
  variants: {
    tone: BADGE_TONES
  },
  defaultVariants: {
    tone: 'neutral'
  }
});

export interface BadgeProps extends VariantProps<typeof badgeVariants> {
  children: React.ReactNode;
  className?: string;
}

function Badge({ tone = 'neutral', className, children }: BadgeProps) {
  return (
    <span data-slot="badge" data-variant={tone} className={cn(badgeVariants({ tone }), className)}>
      {children}
    </span>
  );
}

export { Badge, badgeVariants };
