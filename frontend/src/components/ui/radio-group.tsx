import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Circle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { RadioGroup as RadioGroupPrimitive } from 'radix-ui';

/** Persisted exclusive choices live here, per the vendored shadcn skill
 * (FieldSet/radio semantics): the group announces one checked item with
 * real radio behaviour — roving focus and arrow keys come from Radix.
 * Two item shapes, both already the house's: `indicator`, the classic
 * circle of the merge-mode list, composed with a `Label htmlFor` beside
 * it; and `segment`, the pill of the Appearance toggles (theme and
 * navigation theme), whose selected fill the variant carries verbatim —
 * migrating a hand-rolled `role="radiogroup"` changes its mechanism,
 * not its rendering. */

function RadioGroup({ className, ...props }: React.ComponentProps<typeof RadioGroupPrimitive.Root>) {
  return <RadioGroupPrimitive.Root data-slot="radio-group" className={cn('grid gap-3', className)} {...props} />;
}

const radioGroupItemVariants = cva('', {
  variants: {
    variant: {
      indicator:
        'aspect-square size-4 shrink-0 rounded-full border border-input bg-transparent shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50',
      segment:
        'inline-flex min-h-[44px] items-center gap-1.5 rounded-md px-3 py-1.5 text-meta font-medium text-muted transition-colors select-none hover:text-ink data-[state=checked]:bg-surface data-[state=checked]:text-ink data-[state=checked]:shadow-sm disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0'
    }
  },
  defaultVariants: {
    variant: 'indicator'
  }
});

function RadioGroupItem({
  className,
  variant = 'indicator',
  children,
  ...props
}: React.ComponentProps<typeof RadioGroupPrimitive.Item> & VariantProps<typeof radioGroupItemVariants>) {
  return (
    <RadioGroupPrimitive.Item
      data-slot="radio-group-item"
      data-variant={variant}
      className={cn(radioGroupItemVariants({ variant }), className)}
      {...props}
    >
      {variant === 'segment' ? (
        children
      ) : (
        <RadioGroupPrimitive.Indicator
          data-slot="radio-group-indicator"
          className="relative flex items-center justify-center"
        >
          <Circle className="absolute top-1/2 left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 fill-primary text-primary" />
        </RadioGroupPrimitive.Indicator>
      )}
    </RadioGroupPrimitive.Item>
  );
}

export { RadioGroup, RadioGroupItem, radioGroupItemVariants };
