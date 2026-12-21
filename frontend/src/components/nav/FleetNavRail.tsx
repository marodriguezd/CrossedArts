import type { ReactNode } from 'react';

import type { FleetNavIcon } from './FleetNavBar.tsx';

/**
 * FleetNavRail — the canonical FleetNavBar standing vertical on the desktop's
 * left edge (≥lg), the desktop half of the fleet's responsive navigation
 * standard. It is a house component, not part of the vendored module: it
 * reuses the module's theming contract (the same `--fleetnav-*` variables,
 * set once in src/index.css from the house `--c-*` tokens) and its geometry —
 * a frosted rectangle floating detached from the edges, 1.5rem corner radius,
 * equal segments whose selected destination fills the whole segment with a
 * 1rem-radius squircle block carrying its icon and label. Where the bar lays
 * its segments in a row, the rail stacks them in a column; nothing else
 * changes. Brand goes on top (`header`), the sidebar's footer content
 * (storage state and actions) at the bottom (`footer`).
 */
export interface FleetNavRailItem {
  id: string;
  label: string;
  icon: FleetNavIcon;
}

export interface FleetNavRailProps {
  items: FleetNavRailItem[];
  activeId: string;
  onSelect: (id: string) => void;
  ariaLabel?: string;
  header?: ReactNode;
  footer?: ReactNode;
}

export function FleetNavRail({ items, activeId, onSelect, ariaLabel, header, footer }: FleetNavRailProps) {
  return (
    <aside
      className="fixed bottom-3 left-3 top-3 z-40 hidden w-56 flex-col rounded-[1.5rem] border p-1 shadow-[0_12px_36px_rgba(0,0,0,0.5)] backdrop-blur-xl lg:flex"
      style={{
        backgroundColor: 'var(--fleetnav-surface)',
        borderColor: 'var(--fleetnav-border)'
      }}
    >
      {header ? <div className="px-3 pb-2 pt-3">{header}</div> : null}
      <nav aria-label={ariaLabel} className="flex flex-1 flex-col gap-1 overflow-y-auto px-1 py-1">
        {items.map(({ id, icon: Icon, label }) => {
          const active = activeId === id;
          return (
            <button
              key={id}
              type="button"
              className="flex min-h-12 w-full min-w-0 cursor-pointer items-center gap-3 rounded-[1rem] px-3 py-[0.4rem] text-left transition-all duration-200 outline-none focus-visible:outline-2 focus-visible:[outline-color:var(--fleetnav-selected-bg)] active:scale-[0.98] motion-reduce:transition-none"
              style={
                active
                  ? {
                      backgroundColor: 'var(--fleetnav-selected-bg)',
                      color: 'var(--fleetnav-selected-fg)'
                    }
                  : { color: 'var(--fleetnav-fg)' }
              }
              onClick={() => onSelect(id)}
              aria-label={label}
              aria-current={active ? 'page' : undefined}
            >
              <Icon size={22} className="h-[22px] w-[22px] shrink-0" />
              <span className="min-w-0 truncate text-[0.72rem] font-medium">{label}</span>
            </button>
          );
        })}
      </nav>
      {footer ? (
        <div className="border-t px-2 py-3" style={{ borderColor: 'var(--fleetnav-border)' }}>
          {footer}
        </div>
      ) : null}
    </aside>
  );
}
