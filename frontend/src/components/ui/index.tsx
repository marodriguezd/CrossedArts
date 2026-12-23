import React from 'react';
import { Search, X } from 'lucide-react';
import { cn } from './primitives.ts';
import { useLanguage } from '../../hooks/useLanguage.ts';

/** `cn` and `Kbd` live in primitives.ts because a .tsx cannot be imported from the test
 * runner; re-exported here so existing consumers keep working. */
export { cn, Kbd, resolveProgress, SectionHeading } from './primitives.ts';
export type { KbdProps, ResolvedProgress, SectionHeadingProps } from './primitives.ts';
export { INPUT_CLS } from './InputField.tsx';
export { EntityIcon, ENTITY_ICONS } from './EntityIcon.tsx';
export type { EntityIconProps } from './EntityIcon.tsx';
export { Button, buttonVariants } from './button.tsx';
export type { ButtonProps } from './button.tsx';
export { Badge, badgeVariants } from './badge.tsx';
export type { BadgeProps } from './badge.tsx';
export { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from './card.tsx';
export { Alert, AlertTitle, AlertDescription, alertVariants } from './alert.tsx';
export type { AlertProps, AlertTone } from './alert.tsx';
export {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
  emptyMediaVariants
} from './empty.tsx';
export type { EmptyMediaProps } from './empty.tsx';

interface ChipProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  children: React.ReactNode;
}

/** Selectable pill: the active state does NOT depend on color alone (fill + border + weight, aria-pressed). */
export const Chip: React.FC<ChipProps> = ({ active = false, className, children, type = 'button', ...props }) => (
  <button
    type={type}
    aria-pressed={active}
    className={cn(
      'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-meta font-medium transition-all duration-fast active:scale-[0.97] select-none',
      active
        ? 'bg-ink text-canvas border-ink shadow-card'
        : 'bg-surface text-muted border-line hover:text-ink hover:border-line-strong',
      className
    )}
    {...props}
  >
    {children}
  </button>
);

interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  label: string;
  className?: string;
  onSubmit?: () => void;
  autoFocus?: boolean;
}

export const SearchInput: React.FC<SearchInputProps> = ({
  value,
  onChange,
  placeholder,
  label,
  className,
  onSubmit,
  autoFocus
}) => {
  const { t } = useLanguage();
  // The default placeholder follows the UI language like every other string.
  const hint = placeholder ?? t('ui.searchPlaceholder');
  return (
    <div className={cn('relative flex items-center', className)}>
      <label htmlFor={`search-${label.replace(/\s+/g, '-').toLowerCase()}`} className="sr-only">
        {label}
      </label>
      <Search size={15} aria-hidden="true" className="pointer-events-none absolute left-3 text-faint" />
      <input
        id={`search-${label.replace(/\s+/g, '-').toLowerCase()}`}
        type="search"
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && onSubmit) onSubmit();
        }}
        placeholder={hint}
        className={cn(
          'h-9 w-full rounded-lg border border-line bg-surface pl-9 pr-8 text-secondary text-ink',
          'placeholder:text-faint focus:border-accent/50 focus:outline-none focus-visible:outline-none',
          'transition-colors duration-fast',
          className
        )}
      />
      {value && (
        <button
          type="button"
          aria-label={t('ui.clearSearch')}
          onClick={() => onChange('')}
          className="absolute right-2 text-faint hover:text-ink transition-colors"
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
};

/* SectionHeading lives in ./primitives.ts so its ARIA can be asserted
 * against HTML rendered by the test runner, which cannot import .tsx. Re-exported above. */
