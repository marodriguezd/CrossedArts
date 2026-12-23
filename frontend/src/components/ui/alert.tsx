import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

type AlertTone = 'success' | 'error' | 'info' | 'warning';

const ALERT_TONES: Record<AlertTone, string> = {
  success: 'bg-success-soft border-success/30 text-success',
  error: 'bg-error-soft border-error/30 text-error',
  info: 'bg-info-soft border-info/30 text-info',
  warning: 'bg-warning-soft border-warning/30 text-warning'
};

/** shadcn Alert composition carrying the house InlineStatus verbatim: the
 * tone record and the root classes are the ones InlineStatus produced, and
 * the root keeps its `role="status"` + `aria-live="polite"` contract (the
 * house surface announces politely; it is a status line, not an assertive
 * alert). AlertTitle/AlertDescription give new callers the full shadcn
 * composition; existing callers keep passing their children directly. */
const alertVariants = cva('flex items-start gap-2 rounded-lg border px-3 py-2 text-meta', {
  variants: {
    tone: ALERT_TONES
  },
  defaultVariants: {
    tone: 'info'
  }
});

export interface AlertProps extends React.ComponentProps<'div'>, VariantProps<typeof alertVariants> {}

function Alert({ className, tone = 'info', ...props }: AlertProps) {
  return (
    <div
      data-slot="alert"
      data-variant={tone}
      role="status"
      aria-live="polite"
      className={cn(alertVariants({ tone }), className)}
      {...props}
    />
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="alert-title" className={cn('font-semibold', className)} {...props} />;
}

function AlertDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="alert-description" className={cn('min-w-0', className)} {...props} />;
}

export { Alert, AlertTitle, AlertDescription, alertVariants };
export type { AlertTone };
