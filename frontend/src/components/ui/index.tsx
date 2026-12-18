import React from 'react';
import { Search, X } from 'lucide-react';
import { cn } from './primitives.ts';
import { useLanguage } from '../../hooks/useLanguage.ts';

/** `cn` and `Kbd` live in primitives.ts because a .tsx cannot be imported from the test
 * runner; re-exported here so existing consumers keep working. */
export { cn, Kbd, ProgressBar, resolveProgress, SectionHeading } from './primitives.ts';
export type { KbdProps, ProgressBarProps, ResolvedProgress, SectionHeadingProps } from './primitives.ts';
export { ModalShell } from './ModalShell.tsx';
export type { ModalShellProps } from './ModalShell.tsx';
export { INPUT_CLS } from './InputField.tsx';
export { EntityIcon, ENTITY_ICONS } from './EntityIcon.tsx';
export type { EntityIconProps } from './EntityIcon.tsx';
export { Button, buttonVariants } from './button.tsx';
export type { ButtonProps } from './button.tsx';
export { Badge, badgeVariants } from './badge.tsx';
export type { BadgeProps } from './badge.tsx';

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

/* ProgressBar and SectionHeading live in ./primitives.ts so their ARIA can be asserted
 * against HTML rendered by the test runner, which cannot import .tsx. Re-exported above. */

interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  hint?: string;
  action?: React.ReactNode;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({ icon, title, hint, action, className }) => (
  <div className={cn('flex flex-col items-center justify-center gap-2 py-14 text-center', className)}>
    {icon && <div className="mb-1 text-faint">{icon}</div>}
    <p className="type-section text-ink">{title}</p>
    {hint && <p className="type-secondary max-w-sm">{hint}</p>}
    {action && <div className="mt-3">{action}</div>}
  </div>
);

type StatusTone = 'success' | 'error' | 'info' | 'warning';

interface InlineStatusProps {
  tone?: StatusTone;
  children: React.ReactNode;
  className?: string;
}

const STATUS_TONES: Record<StatusTone, string> = {
  success: 'bg-success-soft border-success/30 text-success',
  error: 'bg-error-soft border-error/30 text-error',
  info: 'bg-info-soft border-info/30 text-info',
  warning: 'bg-warning-soft border-warning/30 text-warning'
};

export const InlineStatus: React.FC<InlineStatusProps> = ({ tone = 'info', children, className }) => (
  <div
    role="status"
    aria-live="polite"
    className={cn('flex items-start gap-2 rounded-lg border px-3 py-2 text-meta', STATUS_TONES[tone], className)}
  >
    {children}
  </div>
);

interface PanelProps {
  children: React.ReactNode;
  className?: string;
  as?: 'div' | 'section' | 'article';
}

/** Contained surface. Use ONLY when a block needs its own border. */
export const Panel: React.FC<PanelProps> = ({ children, className, as: Tag = 'div' }) => (
  <Tag className={cn('rounded-xl border border-line bg-surface shadow-card', className)}>{children}</Tag>
);
