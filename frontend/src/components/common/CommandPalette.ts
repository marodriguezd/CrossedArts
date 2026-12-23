import {
  Fragment,
  createElement,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode
} from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  ClipboardList,
  CornerDownLeft,
  FileDown,
  FileText,
  GraduationCap,
  Lightbulb,
  Search,
  SearchX,
  StickyNote,
  Target,
  X,
  Zap
} from 'lucide-react';
import { Command as CmdkCommand, CommandGroup, CommandInput, CommandItem, CommandList } from 'cmdk';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { Kbd } from '../ui/primitives.ts';
import { isTopOverlay, pushOverlay, removeOverlay } from '../../services/overlayStack.ts';
import { useLanguage } from '../../hooks/useLanguage.ts';
import {
  groupPaletteItems,
  matchPaletteItems,
  segmentForHighlight,
  type HighlightSegment,
  type PaletteGroup,
  type PaletteItem,
  type PaletteMatch
} from '../../services/commandPalette.ts';

/**
 * Command palette on the system pieces: a Radix Dialog (modality, focus trap,
 * Escape, focus return) holding a cmdk Command (combobox/listbox semantics,
 * keyboard navigation, selection). Filtering is NOT cmdk's: the house service
 * (`matchPaletteItems`) ranks title/subtitle/body matches and produces the
 * exact ranges the `<mark>` highlighting paints, which cmdk's scorer cannot
 * reproduce — so the Command runs with `shouldFilter={false}` and only the
 * matched items are rendered, already grouped by `groupPaletteItems`.
 *
 * In `.ts` with `createElement`, on purpose: the test runner strips types but
 * not JSX, so a `.tsx` file cannot be imported from the suite; JSX-free code
 * lets the render test mount the real composition in jsdom. Same reason
 * `ui/drawer.ts` composes the Radix primitives directly instead of importing
 * `ui/dialog.tsx`, and `Kbd` lives in `components/ui/primitives.ts`. The
 * catalog twin of this composition is `ui/command.tsx`.
 */

const h = createElement;

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  items: PaletteItem[];
  onExecute: (item: PaletteItem) => void;
  onSearchAll?: (query: string) => void;
  /** Initial query, seeded on every open. Exists for testability: without it `<mark>` highlighting is unreachable from a mounted render, since state would always start empty. */
  initialQuery?: string;
}

const GROUP_ICONS: Record<PaletteGroup, ComponentType<{ size?: number }>> = {
  accion: Zap,
  meta: Target,
  curso: GraduationCap,
  libro: BookOpen,
  recurso: FileDown,
  practica: ClipboardList,
  leccion: FileText,
  nota: StickyNote,
  concepto: Lightbulb
};

export function CommandPalette({ isOpen, onClose, items, onExecute, onSearchAll, initialQuery }: CommandPaletteProps) {
  const { effective } = useLanguage();
  // State already starts seeded, not only via the effect: a render that never
  // runs effects must still see `initialQuery`, or the seeded query would be
  // invisible outside the browser. The open effect covers real reopen cases.
  const [query, setQuery] = useState(initialQuery ?? '');
  const previouslyFocused = useRef<HTMLElement | null>(null);

  const matches = useMemo(() => matchPaletteItems(items, query), [items, query]);
  const results = useMemo(() => matches.map((match) => match.item), [matches]);
  const groups = useMemo(() => groupPaletteItems(matches, effective), [matches, effective]);

  useEffect(() => {
    if (!isOpen) return;
    setQuery(initialQuery ?? '');
    previouslyFocused.current = (typeof document !== 'undefined' ? document.activeElement : null) as HTMLElement | null;
    // The overlay registry is the house's Escape arbitration: overlays below
    // the palette (the AI drawer, dialogs) consult it before answering Escape,
    // so the palette must register while open even though Radix owns its own
    // dismissal — see `onEscapeKeyDown` on the content.
    pushOverlay('command-palette');
    return () => {
      removeOverlay('command-palette');
    };
  }, [isOpen, initialQuery]);

  // Unmount-while-open: Radix's `onCloseAutoFocus` covers the normal close;
  // if the palette leaves the tree while open, the focus still goes back.
  useEffect(() => {
    return () => {
      previouslyFocused.current?.focus?.();
    };
  }, []);

  /** Segments render as React children, which ESCAPE them: a note may hold `<script>` or Markdown and must SHOW as text, never execute. Hence no `dangerouslySetInnerHTML`. */
  const highlighted = (text: string, ranges: PaletteMatch['titleRanges']): ReactNode => {
    if (!text) return null;
    const segments: HighlightSegment[] = segmentForHighlight(text, ranges);
    return segments.map((segment, index) =>
      segment.match
        ? h('mark', { key: index, className: 'rounded bg-accent-soft px-0.5 font-semibold text-ink' }, segment.text)
        : h(Fragment, { key: index }, segment.text)
    );
  };

  const execute = (item: PaletteItem | undefined) => {
    if (!item) return;
    onExecute(item);
    onClose();
  };

  const renderOption = (match: PaletteMatch) => {
    const item = match.item;
    const Icon = GROUP_ICONS[item.group];

    // cmdk owns the selection: the active row is the one with
    // `data-selected="true"`, and the row's ornaments (marker bar, icon chip,
    // Enter hint) follow it through the `group` variants instead of a React
    // state index the palette no longer keeps.
    return h(
      CommandItem,
      {
        key: item.id,
        value: item.id,
        onSelect: () => execute(item),
        className:
          'group relative mx-1.5 flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 transition-colors duration-fast data-[selected=true]:bg-accent-soft'
      },
      h('span', {
        key: 'marca',
        'aria-hidden': 'true',
        className:
          'absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-full bg-accent opacity-0 transition-opacity group-data-[selected=true]:opacity-100'
      }),
      h(
        'span',
        {
          key: 'icono',
          'aria-hidden': 'true',
          className:
            'flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-surface text-muted group-data-[selected=true]:border-accent/30 group-data-[selected=true]:bg-accent/10 group-data-[selected=true]:text-accent'
        },
        h(Icon, { size: 14 })
      ),
      h(
        'span',
        { key: 'texto', className: 'min-w-0 flex-1' },
        h(
          'span',
          { key: 'titulo', className: 'block truncate text-secondary font-medium text-ink' },
          highlighted(match.title, match.titleRanges)
        ),
        match.subtitle &&
          h(
            'span',
            { key: 'subtitulo', className: 'block truncate text-micro text-faint' },
            highlighted(match.subtitle, match.subtitleRanges)
          )
      ),
      h(CornerDownLeft, {
        key: 'entrar',
        size: 13,
        'aria-hidden': 'true',
        className: 'hidden shrink-0 text-faint group-data-[selected=true]:block'
      })
    );
  };

  const renderGroup = (group: { group: PaletteGroup; label: string; items: PaletteMatch[] }) =>
    h(
      CommandGroup,
      {
        key: group.group,
        heading: group.label,
        className:
          '[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:text-micro [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wide [&_[cmdk-group-heading]]:text-faint'
      },
      group.items.map(renderOption)
    );

  return h(
    DialogPrimitive.Root,
    {
      open: isOpen,
      onOpenChange: (open: boolean) => {
        if (!open) onClose();
      }
    },
    h(
      DialogPrimitive.Portal,
      null,
      h(DialogPrimitive.Overlay, {
        className: 'fixed inset-0 z-[70] animate-fade-in bg-ink/40 backdrop-blur-sm'
      }),
      h(
        DialogPrimitive.Content,
        {
          'aria-modal': true,
          'aria-describedby': undefined,
          // Escape belongs to the topmost overlay only: if anything were ever
          // stacked above the palette, Radix must not close it on the way out.
          onEscapeKeyDown: (event: KeyboardEvent) => {
            if (!isTopOverlay('command-palette')) event.preventDefault();
          },
          // The palette has no Radix Trigger (it opens from the hotkey or a
          // plain Shell button), so focus return targets the element that had
          // it when the palette opened, like the hand-rolled palette did.
          onCloseAutoFocus: (event: Event) => {
            event.preventDefault();
            previouslyFocused.current?.focus?.();
          },
          className:
            'fixed left-1/2 top-[10vh] z-[70] flex max-h-[70vh] w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-line bg-raised shadow-pop outline-none'
        },
        h(DialogPrimitive.Title, { key: 'titulo', className: 'sr-only' }, 'Paleta de comandos'),
        h(
          CmdkCommand,
          {
            key: 'comando',
            shouldFilter: false,
            label: 'Paleta de comandos',
            className: 'flex min-h-0 flex-1 flex-col'
          },
          h(
            'div',
            { key: 'campo', className: 'flex items-center gap-2 border-b border-line px-3' },
            h(Search, { key: 'lupa', size: 16, 'aria-hidden': 'true', className: 'shrink-0 text-faint' }),
            h(CommandInput, {
              key: 'entrada',
              'aria-label': 'Buscar y saltar a',
              value: query,
              onValueChange: (value: string) => setQuery(value),
              placeholder: 'Busca cursos, lecciones, notas o acciones…',
              className:
                'h-12 w-full bg-transparent text-secondary text-ink placeholder:text-faint focus:outline-none focus-visible:outline-none'
            }),
            h(
              'button',
              {
                key: 'cerrar',
                type: 'button',
                onClick: onClose,
                'aria-label': 'Cerrar paleta de comandos',
                className:
                  'shrink-0 rounded-md p-1 text-faint transition-colors hover:bg-accent-soft hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus'
              },
              h(X, { size: 15, 'aria-hidden': 'true' })
            )
          ),

          // The listbox ALWAYS mounts, even empty: the input's `aria-controls`
          // must point at a real id; if it only existed with results, the
          // reference would dangle exactly in the "no results" case.
          h(
            CommandList,
            { key: 'resultados', label: 'Resultados de la paleta', className: 'min-h-0 flex-1 overflow-y-auto' },
            groups.map(renderGroup)
          ),

          // The empty message sits OUTSIDE the listbox (its content is not
          // options), as a sibling of the list — cmdk's own Empty renders
          // inside it, so the palette renders its own.
          results.length === 0 &&
            h(
              'div',
              { key: 'vacio', className: 'flex flex-col items-center gap-2 px-4 py-10 text-center' },
              h(SearchX, { size: 20, 'aria-hidden': 'true', className: 'text-faint' }),
              h('p', { key: 't', className: 'text-secondary font-medium text-ink' }, 'Sin resultados'),
              h(
                'p',
                { key: 'd', className: 'type-meta max-w-xs text-faint' },
                `No hay cursos, lecciones, notas ni acciones que coincidan con «${query.trim()}».`
              )
            ),

          query.trim() &&
            onSearchAll &&
            h(
              'div',
              { key: 'handoff', className: 'border-t border-line p-2' },
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => {
                    onSearchAll(query);
                    onClose();
                  },
                  className:
                    'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors duration-fast hover:bg-accent-soft/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus'
                },
                h(
                  'span',
                  { className: 'min-w-0 truncate text-meta text-muted' },
                  'Ver todos los resultados en la Biblioteca'
                ),
                h(CornerDownLeft, { size: 13, 'aria-hidden': 'true', className: 'shrink-0 text-faint' })
              )
            )
        ),

        h(
          'div',
          {
            key: 'pie',
            className: 'flex items-center justify-between gap-3 border-t border-line px-3 py-2'
          },
          h(
            'span',
            { className: 'flex items-center gap-2 text-micro text-faint' },
            h(
              'span',
              { key: 'nav', className: 'flex items-center gap-1' },
              h(
                Kbd,
                { key: 'kbd' },
                h(ArrowUp, { size: 10, 'aria-hidden': 'true' }),
                h(ArrowDown, { size: 10, 'aria-hidden': 'true' })
              ),
              'navegar'
            ),
            h('span', { key: 'abrir', className: 'flex items-center gap-1' }, h(Kbd, { key: 'kbd' }, 'Enter'), 'abrir'),
            h('span', { key: 'cerrar', className: 'flex items-center gap-1' }, h(Kbd, { key: 'kbd' }, 'Esc'), 'cerrar')
          ),
          h(
            'span',
            { key: 'conteo', 'aria-live': 'polite', className: 'shrink-0 text-micro text-faint' },
            results.length === 1 ? '1 resultado' : `${results.length} resultados`
          )
        )
      )
    )
  );
}
