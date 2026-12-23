import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

/** shadcn Empty composition carrying the house EmptyState layout verbatim:
 * the root keeps its centred column with py-14, the media slot keeps the
 * faint tone, the title/description keep the house type scale and the
 * content slot keeps the mt-3 offset the action used to get. Former
 * EmptyState callers map 1:1 — icon → EmptyMedia, title → EmptyTitle,
 * hint → EmptyDescription, action → EmptyContent. */
function Empty({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="empty"
      className={cn('flex flex-col items-center justify-center gap-2 py-14 text-center', className)}
      {...props}
    />
  );
}

function EmptyHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="empty-header" className={cn('flex flex-col items-center gap-2', className)} {...props} />;
}

const emptyMediaVariants = cva('flex items-center justify-center', {
  variants: {
    variant: {
      default: '',
      icon: 'mb-1 text-faint'
    }
  },
  defaultVariants: {
    variant: 'default'
  }
});

export interface EmptyMediaProps extends React.ComponentProps<'div'>, VariantProps<typeof emptyMediaVariants> {}

function EmptyMedia({ className, variant = 'default', ...props }: EmptyMediaProps) {
  return (
    <div
      data-slot="empty-media"
      data-variant={variant}
      className={cn(emptyMediaVariants({ variant }), className)}
      {...props}
    />
  );
}

function EmptyTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="empty-title" className={cn('type-section text-ink', className)} {...props} />;
}

function EmptyDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="empty-description" className={cn('type-secondary max-w-sm', className)} {...props} />;
}

function EmptyContent({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div data-slot="empty-content" className={cn('mt-3 flex flex-col items-center gap-2', className)} {...props} />
  );
}

export { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription, EmptyContent, emptyMediaVariants };
