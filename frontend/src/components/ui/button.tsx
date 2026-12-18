import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';

import { cn } from '@/lib/utils';

type ButtonVariant = 'solid' | 'outline' | 'quiet' | 'danger';
type ButtonSize = 'sm' | 'md';

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  // text-on-accent token: in dark theme the accent fill is light purple and readable ink
  // over it is dark; the token keeps >=4.5:1 in both themes.
  solid: 'bg-accent text-on-accent font-medium border border-transparent hover:opacity-90 shadow-card',
  outline: 'bg-surface text-ink border border-line-strong hover:bg-accent-soft/60',
  quiet: 'bg-transparent text-muted border border-transparent hover:bg-accent-soft/60 hover:text-ink',
  danger: 'bg-transparent text-error border border-error/40 hover:bg-error-soft'
};

/** Disabled state per variant. It used to be `opacity-50` over the WHOLE element, leaving
 * dark text on translucent purple in dark theme (illegible). Semantic surface/ink tokens
 * now keep real contrast (>=4.5:1) while reading unambiguously as disabled. */
const BUTTON_DISABLED: Record<ButtonVariant, string> = {
  solid: 'disabled:bg-line disabled:text-muted disabled:border-line disabled:shadow-none',
  outline: 'disabled:bg-surface disabled:text-muted disabled:border-line',
  quiet: 'disabled:bg-transparent disabled:text-faint',
  danger: 'disabled:bg-transparent disabled:text-muted disabled:border-line'
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-meta rounded-lg gap-1.5',
  md: 'h-9 px-4 text-secondary rounded-lg gap-2'
};

/** shadcn structure (cva + Slot) carrying the house variant records verbatim: the
 * rendered classes are the ones the hand-rolled Button produced, so every existing
 * consumer keeps its exact rendering. */
const buttonVariants = cva(
  'inline-flex items-center justify-center font-medium transition-all duration-fast active:scale-[0.98] select-none disabled:pointer-events-none disabled:active:scale-100',
  {
    variants: {
      variant: {
        solid: `${BUTTON_VARIANTS.solid} ${BUTTON_DISABLED.solid}`,
        outline: `${BUTTON_VARIANTS.outline} ${BUTTON_DISABLED.outline}`,
        quiet: `${BUTTON_VARIANTS.quiet} ${BUTTON_DISABLED.quiet}`,
        danger: `${BUTTON_VARIANTS.danger} ${BUTTON_DISABLED.danger}`
      },
      size: BUTTON_SIZES
    },
    defaultVariants: {
      variant: 'outline',
      size: 'md'
    }
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

function Button({
  className,
  variant = 'outline',
  size = 'md',
  asChild = false,
  type = 'button',
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot.Root : 'button';

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      type={asChild ? undefined : type}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export { Button, buttonVariants };
