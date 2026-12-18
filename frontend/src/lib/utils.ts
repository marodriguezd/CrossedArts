import { type ClassValue } from 'clsx';
import clsx from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * The single `cn` for the whole app (shadcn's `lib/utils` home). The merge is
 * extended with the house semantic tokens — the `--c-*` colors, the semantic
 * type scale, the card/pop/header shadows, the fast/base durations and the
 * shadcn semantic colors — so conflicting utilities resolve by group instead
 * of surviving side by side. One name is deliberately NOT registered as a
 * color: `secondary`. In this house `text-secondary` is a font size (the
 * semantic type scale), a meaning hundreds of components and a pinned test
 * rely on; registering it as a color would make tailwind-merge treat
 * `text-secondary` as a text color and eat real text colors next to it.
 * The theme defines no `--color-secondary` token at all: the name would
 * make Tailwind generate `.text-secondary` as a color and swallow the
 * font size (theme_contrast 30.7 pins the collision rule), and nothing
 * consumed the color binding, so there are no secondary color utilities
 * to register here either.
 */
const customTwMerge = extendTailwindMerge({
  extend: {
    theme: {
      color: [
        'canvas',
        'surface',
        'raised',
        'line',
        'line-strong',
        'ink',
        'muted',
        'faint',
        'accent',
        'accent-soft',
        'on-accent',
        'success',
        'success-soft',
        'warning',
        'warning-soft',
        'error',
        'error-soft',
        'info',
        'info-soft',
        'focus',
        'background',
        'foreground',
        'card',
        'card-foreground',
        'popover',
        'popover-foreground',
        'primary',
        'primary-foreground',
        'muted-foreground',
        'accent-foreground',
        'destructive',
        'destructive-foreground',
        'border',
        'input',
        'ring'
      ]
    },
    classGroups: {
      'font-size': [{ text: ['display', 'title', 'section', 'item', 'body', 'secondary', 'meta', 'micro'] }],
      shadow: [{ shadow: ['card', 'pop', 'header'] }],
      duration: [{ duration: ['fast', 'base'] }]
    }
  }
});

export function cn(...inputs: ClassValue[]): string {
  return customTwMerge(clsx(inputs));
}
