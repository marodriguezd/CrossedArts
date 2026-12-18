import { createElement, type ComponentProps, type ReactNode } from 'react';
import { Dialog as DialogPrimitive } from 'radix-ui';

import { cn } from '../../lib/utils.ts';

/**
 * The navigation drawer: a Dialog (Radix) restated as a left-edge panel.
 * Modality, the focus trap, Escape and focus return to the trigger are
 * Radix's — the hand-rolled trap that used to live in Shell.tsx is gone.
 * Only the geometry (full height, left edge, `w-64`) and the house tokens
 * differ from the centered `ui/dialog.tsx`; the overlay keeps the drawer's
 * historical render (plain `bg-ink/40`, no blur, no enter/exit animation).
 *
 * Written with `createElement` in a `.ts` module, like `primitives.ts`, so
 * the test runner can import and mount it (it cannot import `.tsx`).
 */

/** `data-slot` as a spread: an object literal passed to `createElement` is
 * excess-property-checked against the Radix prop types, which do not declare
 * `data-*` (JSX in `dialog.tsx` gets them for free). */
const slot = (name: string): { 'data-slot': string } => ({ 'data-slot': name });

type DrawerProps = ComponentProps<typeof DialogPrimitive.Root>;

function Drawer({ ...props }: DrawerProps) {
  return createElement(DialogPrimitive.Root, { ...slot('drawer'), ...props });
}

function DrawerTrigger({ ...props }: ComponentProps<typeof DialogPrimitive.Trigger>) {
  return createElement(DialogPrimitive.Trigger, { ...slot('drawer-trigger'), ...props });
}

function DrawerClose({ ...props }: ComponentProps<typeof DialogPrimitive.Close>) {
  return createElement(DialogPrimitive.Close, { ...slot('drawer-close'), ...props });
}

function DrawerOverlay({ className, ...props }: ComponentProps<typeof DialogPrimitive.Overlay>) {
  return createElement(DialogPrimitive.Overlay, {
    ...slot('drawer-overlay'),
    className: cn('fixed inset-0 z-50 bg-ink/40', className),
    ...props
  });
}

export interface DrawerContentProps extends ComponentProps<typeof DialogPrimitive.Content> {
  /** Restyles the overlay this content renders with (the Shell passes
   * `lg:hidden`: above the desktop breakpoint the drawer never shows). */
  overlayClassName?: string;
  children?: ReactNode;
}

function DrawerContent({ className, children, overlayClassName, onOpenAutoFocus, ...props }: DrawerContentProps) {
  return createElement(
    DialogPrimitive.Portal,
    null,
    createElement(DrawerOverlay, { className: overlayClassName }),
    createElement(
      DialogPrimitive.Content,
      {
        ...slot('drawer-content'),
        className: cn(
          'fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-line bg-surface shadow-pop outline-none',
          className
        ),
        onOpenAutoFocus: (event: Event) => {
          onOpenAutoFocus?.(event);
          if (event.defaultPrevented) return;
          // The hand-rolled drawer focused its close button on open (it carried
          // autoFocus); Radix would focus the first focusable element instead,
          // which in this panel is the brand button. The close control opts in
          // with `data-drawer-close` and keeps the initial focus.
          const close = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>('[data-drawer-close]');
          if (close) {
            event.preventDefault();
            close.focus();
          }
        },
        ...props
      },
      children
    )
  );
}

export { Drawer, DrawerTrigger, DrawerClose, DrawerContent };
