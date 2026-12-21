import React, { useEffect, useRef, useState } from 'react';
import {
  LayoutDashboard,
  Library,
  BrainCircuit,
  Network,
  FileText,
  Settings,
  Download,
  Bot,
  type LucideIcon,
  Landmark,
  Menu,
  Search,
  X,
  CalendarCheck,
  BarChart3,
  Target,
  Ellipsis
} from 'lucide-react';
import { exportSqliteFile } from '../../db/exportImport.ts';
import { ThemeToggle } from '../common/ThemeToggle.tsx';
import { PomodoroTimer } from '../common/PomodoroTimer.tsx';
import { Button, Kbd, cn } from '../ui/index.tsx';
import { Drawer, DrawerTrigger, DrawerContent } from '../ui/drawer.ts';
import { FleetNavBar, type FleetNavItem } from '../nav/FleetNavBar.tsx';
import { FleetNavRail } from '../nav/FleetNavRail.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';
import { useNavTheme } from '../../hooks/useNavTheme.ts';

interface ShellProps {
  currentTab: string;
  onNavigate: (tab: string) => void;
  onOpenAI: () => void;
  onOpenCommandPalette: () => void;
  /** Palette state: opening the palette must close the mobile nav drawer, or the two
   * overlays overlap and two Escape handlers run at once. */
  paletteOpen: boolean;
  children: React.ReactNode;
}

interface NavItem {
  id: string;
  labelKey: string;
  icon: LucideIcon;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', labelKey: 'nav.dashboard', icon: LayoutDashboard },
  { id: 'focus', labelKey: 'nav.today', icon: CalendarCheck },
  { id: 'library', labelKey: 'nav.library', icon: Library },
  { id: 'review', labelKey: 'nav.review', icon: BrainCircuit },
  { id: 'goals', labelKey: 'nav.goals', icon: Target },
  { id: 'analytics', labelKey: 'nav.analytics', icon: BarChart3 },
  { id: 'graph', labelKey: 'nav.graph', icon: Network },
  { id: 'notes', labelKey: 'nav.notes', icon: FileText },
  { id: 'settings', labelKey: 'nav.settings', icon: Settings }
];

export const Shell: React.FC<ShellProps> = ({
  currentTab,
  onNavigate,
  onOpenAI,
  onOpenCommandPalette,
  paletteOpen,
  children
}) => {
  const { t } = useLanguage();
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);

  // Navigation theme (Settings → Appearance, persisted; orthogonal to
  // light/dark): 'legacy' renders the sidebar + hamburger drawer below,
  // 'new' renders the fleet's canonical FleetNavBar on mobile and its
  // vertical FleetNavRail on desktop. Legacy is the default and its markup
  // is untouched; the two themes share the views, the active state and the
  // drawer itself — only the navigation chrome changes.
  const [navTheme] = useNavTheme();
  const fleet = navTheme === 'new';

  // In the fleet theme the drawer opens from the bar's «More» segment, not
  // from a DrawerTrigger: the button that opened it is remembered here so
  // the drawer's close can return focus to it, the way Radix returns focus
  // to the legacy hamburger trigger.
  const lastBarTriggerRef = useRef<HTMLButtonElement | null>(null);
  const captureBarTrigger = (event: React.MouseEvent<HTMLDivElement>) => {
    const button = (event.target as HTMLElement).closest('button');
    if (button) lastBarTriggerRef.current = button as HTMLButtonElement;
  };

  /** Platform-appropriate shortcut label: ⌘K on Apple, Ctrl+K elsewhere. */
  const isAppleLike =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');

  useEffect(() => {
    if (paletteOpen) setIsMobileNavOpen(false);
  }, [paletteOpen]);

  // The mobile drawer is a modal dialog on Radix (ui/drawer.ts): the focus trap,
  // Escape and the return of focus to the trigger are the primitive's, not a
  // hand-rolled listener — without the trap, Tab escaped to the background
  // content behind aria-modal.

  const isActive = (id: string) =>
    currentTab === id ||
    (id === 'library' && (currentTab === 'course_detail' || currentTab === 'resource_detail')) ||
    (id === 'notes' && currentTab === 'note_detail');

  const navList = (idPrefix: string) => (
    <nav aria-label={t('shell.mainNav')} className="flex flex-col gap-0.5">
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const active = isActive(item.id);
        return (
          <button
            key={`${idPrefix}-${item.id}`}
            onClick={() => {
              onNavigate(item.id);
              setIsMobileNavOpen(false);
            }}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'relative flex min-h-[44px] items-center gap-3 rounded-lg px-3 py-2 text-secondary transition-all duration-fast active:scale-[0.98]',
              active ? 'bg-accent-soft text-ink font-semibold' : 'text-muted hover:text-ink hover:bg-accent-soft/50'
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-full transition-opacity',
                active ? 'bg-accent opacity-100' : 'opacity-0'
              )}
            />
            <Icon size={17} aria-hidden="true" />
            {t(item.labelKey)}
          </button>
        );
      })}
    </nav>
  );

  const brandButton = (
    <button
      onClick={() => onNavigate('dashboard')}
      className="flex items-center gap-2.5 text-left transition-transform duration-fast active:scale-[0.98]"
      aria-label={t('shell.brandHome')}
    >
      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent text-on-accent shadow-card">
        <Landmark size={18} aria-hidden="true" />
      </span>
      <span className="leading-tight">
        <span className="block font-sans tracking-tight text-item font-bold text-ink">CrossedArts</span>
        <span className="block text-micro text-faint">{t('shell.tagline')}</span>
      </span>
    </button>
  );

  const backupButton = (
    <Button
      variant="outline"
      onClick={() => exportSqliteFile()}
      title={t('shell.exportDb')}
      aria-label={t('shell.exportDb')}
      className="h-11 w-11 px-0 bg-transparent border-line text-muted hover:text-ink active:scale-[0.96]"
    >
      <Download size={16} aria-hidden="true" />
    </Button>
  );

  const aiButton = (
    <Button
      variant="solid"
      onClick={onOpenAI}
      className="h-11 px-2.5 sm:px-3 active:scale-[0.97]"
      aria-label={t('shell.aiTutor')}
    >
      <Bot size={16} aria-hidden="true" />
      <span className="hidden sm:inline">{t('shell.aiTutor')}</span>
    </Button>
  );

  const paletteTrigger = (
    <button
      type="button"
      onClick={() => {
        onOpenCommandPalette();
        setIsMobileNavOpen(false);
      }}
      aria-keyshortcuts={isAppleLike ? 'Meta+K' : 'Control+K'}
      className="flex h-11 w-full items-center gap-2 rounded-lg border border-line bg-surface px-2.5 sm:px-3 text-meta text-faint transition-all duration-fast hover:border-accent/50 hover:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus active:scale-[0.99]"
    >
      <Search size={15} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left">{t('shell.searchPlaceholder')}</span>
      <Kbd className="shrink-0 hidden md:inline-flex">{isAppleLike ? '⌘K' : 'Ctrl K'}</Kbd>
    </button>
  );

  // The one active destination both navigation themes highlight: the view's
  // own item, or its parent for the detail views (same rule as isActive).
  const activeNavId = NAV_ITEMS.find((item) => isActive(item.id))?.id ?? '';

  // Fleet theme, mobile: the four primary destinations ride the bar; the
  // remaining five stay one tap away in the drawer, behind «More».
  const fleetItems: FleetNavItem[] = [
    { id: 'dashboard', label: t('nav.dashboard'), icon: LayoutDashboard },
    { id: 'focus', label: t('nav.today'), icon: CalendarCheck },
    { id: 'library', label: t('nav.library'), icon: Library },
    { id: 'review', label: t('nav.review'), icon: BrainCircuit },
    { id: 'more', label: t('nav.more'), icon: Ellipsis }
  ];

  const handleFleetSelect = (id: string) => {
    if (id === 'more') {
      setIsMobileNavOpen(true);
      return;
    }
    onNavigate(id);
  };

  // Fleet theme, desktop: the rail's footer is the legacy sidebar's footer —
  // the storage state, with the backup and theme actions the header gives up
  // at ≥lg in this theme (they stay in the header below that breakpoint).
  const railFooter = (
    <>
      <div className="px-2">
        <p className="type-micro">{t('shell.localBadge')}</p>
        <p className="type-meta mt-1 leading-relaxed">{t('shell.localDesc')}</p>
      </div>
      <div className="mt-3 flex items-center gap-2 px-1">
        {backupButton}
        <ThemeToggle compact />
      </div>
    </>
  );

  return (
    <Drawer open={isMobileNavOpen} onOpenChange={setIsMobileNavOpen}>
      <div className="min-h-screen bg-canvas text-ink">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[80] focus:rounded-lg focus:border focus:border-line focus:bg-surface focus:px-4 focus:py-2 focus:text-meta focus:font-medium focus:text-ink focus:shadow-pop"
        >
          {t('shell.skipLink')}
        </a>

        {!fleet && (
          <aside className="fixed inset-y-0 left-0 z-40 hidden w-60 flex-col border-r border-line bg-surface lg:flex">
            <div className="px-4 py-5">{brandButton}</div>
            <div className="flex-1 overflow-y-auto px-3 pb-4">{navList('side')}</div>
            <div className="border-t border-line px-4 py-4">
              <p className="type-micro">{t('shell.localBadge')}</p>
              <p className="type-meta mt-1 leading-relaxed">{t('shell.localDesc')}</p>
            </div>
          </aside>
        )}

        {fleet && (
          <FleetNavRail
            items={NAV_ITEMS.map((item) => ({ id: item.id, label: t(item.labelKey), icon: item.icon }))}
            activeId={activeNavId}
            onSelect={onNavigate}
            ariaLabel={t('shell.mainNav')}
            header={brandButton}
            footer={railFooter}
          />
        )}

        <DrawerContent
          id="mobile-nav"
          aria-modal={true}
          aria-label={t('shell.mobileNav')}
          className={fleet ? 'lg:hidden z-[1002]' : 'lg:hidden'}
          overlayClassName={fleet ? 'lg:hidden z-[1001]' : 'lg:hidden'}
          onCloseAutoFocus={
            fleet
              ? (event) => {
                  // No DrawerTrigger in this theme: return the focus to the
                  // bar segment that opened the drawer (see lastBarTriggerRef).
                  const trigger = lastBarTriggerRef.current;
                  if (trigger) {
                    event.preventDefault();
                    trigger.focus();
                  }
                }
              : undefined
          }
        >
          <div className="flex items-center justify-between px-4 py-4">
            {brandButton}
            <Button
              variant="quiet"
              data-drawer-close
              onClick={() => setIsMobileNavOpen(false)}
              aria-label={t('shell.closeNav')}
              className="h-11 w-11 px-0 hover:bg-transparent active:scale-100 transition-none"
            >
              <X size={18} aria-hidden="true" />
            </Button>
          </div>
          <div className="flex-1 overflow-y-auto px-3 pb-4">
            <div className="mb-3 block sm:hidden px-1">
              <p className="type-micro mb-1.5 text-faint">{t('shell.studyTimer')}</p>
              <PomodoroTimer />
            </div>
            {navList('drawer')}
          </div>
          <div className="border-t border-line p-3">{backupButton}</div>
        </DrawerContent>

        <div className={cn('flex min-h-screen flex-col', fleet ? 'lg:pl-64' : 'lg:pl-60')}>
          <header className="sticky top-0 z-30 border-b border-line bg-canvas/90 backdrop-blur-sm">
            <div className="mx-auto flex h-14 w-full max-w-7xl items-center gap-2 sm:gap-3 px-3 sm:px-6 lg:px-8">
              {!fleet && (
                <DrawerTrigger asChild>
                  <button
                    aria-label={t('shell.openNav')}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-line text-muted hover:text-ink lg:hidden"
                  >
                    <Menu size={18} aria-hidden="true" />
                  </button>
                </DrawerTrigger>
              )}

              <div className="hidden shrink-0 lg:block">{null}</div>

              <div className="min-w-0 flex-1">{paletteTrigger}</div>

              <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
                <div className="hidden sm:block">
                  <PomodoroTimer />
                </div>
                <span className={cn('hidden sm:block', fleet && 'lg:hidden')}>{backupButton}</span>
                {aiButton}
                <span className={fleet ? 'lg:hidden' : undefined}>
                  <ThemeToggle compact />
                </span>
              </div>
            </div>
          </header>

          <main
            id="main-content"
            tabIndex={-1}
            className={cn(
              'mx-auto w-full max-w-7xl flex-1 px-4 focus:outline-none sm:px-6 lg:px-8',
              fleet ? 'pt-8 pb-28 lg:pb-8' : 'py-8'
            )}
          >
            {children}
          </main>
        </div>

        {fleet && (
          <div className="lg:hidden" onClickCapture={captureBarTrigger}>
            <FleetNavBar
              items={fleetItems}
              activeId={activeNavId}
              onSelect={handleFleetSelect}
              ariaLabel={t('shell.mainNav')}
            />
          </div>
        )}
      </div>
    </Drawer>
  );
};
