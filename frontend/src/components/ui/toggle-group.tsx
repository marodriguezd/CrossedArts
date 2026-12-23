import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';
import { ToggleGroup as ToggleGroupPrimitive } from 'radix-ui';

/** Option sets (2–7 choices) live here, per the vendored shadcn skill:
 * «Option sets (2–7 choices) use ToggleGroup. Don't loop Button with manual
 * active state». The item variants carry the house's established selected
 * looks verbatim — `default` is the accent-soft fill of the Analytics metric
 * switch, `surface` the raised fill of the Dashboard metric switch, `solid`
 * the ink fill of the difficulty selectors, `card` the bordered option cards
 * of the review mode selector and `pill` the Chip look — so migrating a
 * hand-rolled set changes its mechanism (roving focus, arrow keys, and the
 * pressed state announced by Radix itself), not its rendering.
 *
 * A `type="single"` group empties when its active item is pressed again
 * (Radix semantics: `onValueChange` receives ''); a set that must always
 * hold a choice ignores the empty value in its handler. */

const ToggleGroupContext = React.createContext<VariantProps<typeof toggleGroupItemVariants>>({});

function ToggleGroup({
  className,
  variant,
  size,
  children,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Root> & VariantProps<typeof toggleGroupItemVariants>) {
  return (
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      data-variant={variant}
      data-size={size}
      className={cn('flex items-center gap-1', className)}
      {...props}
    >
      <ToggleGroupContext.Provider value={{ variant, size }}>{children}</ToggleGroupContext.Provider>
    </ToggleGroupPrimitive.Root>
  );
}

const toggleGroupItemVariants = cva(
  'inline-flex items-center justify-center gap-1.5 text-meta font-medium whitespace-nowrap transition-colors duration-fast select-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default:
          'rounded-md text-muted hover:text-ink data-[state=on]:bg-accent-soft data-[state=on]:text-ink data-[state=on]:shadow-card',
        surface:
          'rounded-md text-muted hover:text-ink data-[state=on]:bg-surface data-[state=on]:text-ink data-[state=on]:shadow-sm',
        solid:
          'rounded-lg text-muted hover:text-ink data-[state=on]:bg-ink data-[state=on]:font-semibold data-[state=on]:text-canvas',
        card: 'rounded-xl border border-line bg-canvas text-muted hover:border-line-strong hover:text-ink data-[state=on]:border-accent/50 data-[state=on]:bg-accent-soft data-[state=on]:font-semibold data-[state=on]:text-ink data-[state=on]:shadow-card',
        pill: 'rounded-full border border-line bg-surface text-muted transition-all hover:border-line-strong hover:text-ink data-[state=on]:border-ink data-[state=on]:bg-ink data-[state=on]:text-canvas data-[state=on]:shadow-card active:scale-[0.97]'
      },
      size: {
        default: 'px-3 py-1.5',
        sm: 'px-3 py-1'
      }
    },
    defaultVariants: {
      variant: 'default',
      size: 'default'
    }
  }
);

function ToggleGroupItem({
  className,
  variant,
  size,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item> & VariantProps<typeof toggleGroupItemVariants>) {
  const context = React.useContext(ToggleGroupContext);
  const resolvedVariant = variant ?? context.variant;
  const resolvedSize = size ?? context.size;

  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      data-variant={resolvedVariant}
      data-size={resolvedSize}
      className={cn(toggleGroupItemVariants({ variant: resolvedVariant, size: resolvedSize }), className)}
      {...props}
    />
  );
}

export { ToggleGroup, ToggleGroupItem, toggleGroupItemVariants };
