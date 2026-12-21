import type { ComponentType } from 'react';

// FleetNavBar — the fleet's shared mobile navigation bar for the shadcn/web
// apps (pilot: Zen; second adopter: youtube-summarizer, same Verdigrís
// identity). ONE self-contained file: copy it as-is into another repo and
// the only things that change are the items (destinations/icons) passed by
// props and the theme variables. It depends on React alone — the icons
// arrive by props, typed as a generic component so the module does not
// even couple to lucide-react (any icon set with size/className works;
// LucideIcon components satisfy the type directly).
//
// Theming contract — the component styles itself with its own CSS
// variables, each with the house Verdigrís value as fallback, so a bare
// adopter renders Verdigrís with zero setup:
//   --fleetnav-surface      frosted bar background (glass, with alpha)
//   --fleetnav-border       bar border color
//   --fleetnav-selected-bg  selected block background (fallback #295017)
//   --fleetnav-selected-fg  selected block content   (fallback #C0F0A5)
//   --fleetnav-fg           unselected icon+label tone (no fill)
// An adopter re-skins the bar by setting the variables on any ancestor —
// never by editing this file. The frost (backdrop-blur) and the shadow are
// fixed parts of the standard.
//
// Geometry (Mountain standard, measured reference ≈383×64 dp): a wide
// frosted rectangle floating detached from every edge — moderate corner
// radius (1.5rem, always less than half the bar height; NEVER an oval) —
// with equal segments; the selected destination fills its whole segment
// with a squircle block (radius 1rem ≈ 30% of the block height, never
// semicircular) carrying its icon and label inside.
//
// Visibility is a per-app parameter, never a variant of this file:
// `hideFromMd` hides the bar from the md breakpoint up for apps that have
// their own desktop navigation there (Zen); apps where this bar is the
// only navigation (youtube-summarizer) leave it off and the bar never
// hides. Default: never hide.

export interface FleetNavIconProps {
  size?: number | string;
  className?: string;
}

export type FleetNavIcon = ComponentType<FleetNavIconProps>;

export interface FleetNavItem {
  id: string;
  label: string;
  icon: FleetNavIcon;
}

export interface FleetNavBarProps {
  items: FleetNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
  ariaLabel?: string;
  /** Hide the bar from the md breakpoint up (apps with desktop navigation). Default: never hide. */
  hideFromMd?: boolean;
}

export function FleetNavBar({
  items,
  activeId,
  onSelect,
  ariaLabel = 'Main navigation',
  hideFromMd = false,
}: FleetNavBarProps) {
  return (
    <nav
      className={`fixed right-[calc(0.75rem+var(--safe-area-inset-right,env(safe-area-inset-right,0px)))] bottom-[calc(0.75rem+var(--safe-area-inset-bottom,env(safe-area-inset-bottom,0px)))] left-[calc(0.75rem+var(--safe-area-inset-left,env(safe-area-inset-left,0px)))] z-[1000] mx-auto flex max-w-[480px] items-center gap-1 rounded-[1.5rem] border p-1 shadow-[0_12px_36px_rgba(0,0,0,0.5)] backdrop-blur-xl${hideFromMd ? ' md:hidden' : ''}`}
      style={{
        backgroundColor: 'var(--fleetnav-surface, rgb(36 40 43 / 0.8))',
        borderColor: 'var(--fleetnav-border, #33343D)',
      }}
      aria-label={ariaLabel}
    >
      {items.map(({ id, icon: Icon, label }) => {
        const active = activeId === id;
        return (
          <button
            key={id}
            type="button"
            className="flex min-h-12 min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-[0.15rem] rounded-[1rem] px-1 py-[0.4rem] transition-all duration-200 outline-none focus-visible:outline-2 focus-visible:[outline-color:var(--fleetnav-selected-bg,#295017)] active:scale-92 motion-reduce:transition-none"
            style={
              active
                ? {
                    backgroundColor: 'var(--fleetnav-selected-bg, #295017)',
                    color: 'var(--fleetnav-selected-fg, #C0F0A5)',
                  }
                : { color: 'var(--fleetnav-fg, #C4C5D6)' }
            }
            onClick={() => onSelect(id)}
            aria-label={label}
            aria-current={active ? 'page' : undefined}
          >
            <Icon size={22} className="h-[clamp(18px,4.5vmin,22px)] w-[clamp(18px,4.5vmin,22px)] shrink-0" />
            <span className="max-w-[95%] truncate text-[0.72rem] font-medium">{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
