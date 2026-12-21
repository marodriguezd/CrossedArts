import type { Meta, StoryObj } from '@storybook/react-vite';
import { ScrollArea } from './scroll-area.tsx';
import { Separator } from './separator.tsx';
import { storyT } from '../../stories/harness.ts';

const DESTINATIONS = [
  'nav.dashboard',
  'nav.today',
  'nav.library',
  'nav.review',
  'nav.goals',
  'nav.analytics',
  'nav.graph',
  'nav.notes',
  'nav.settings'
] as const;

/** Scrollable region with the house scrollbar, over a list longer than its frame. */
const meta: Meta<typeof ScrollArea> = {
  title: 'Componentes/ScrollArea',
  component: ScrollArea,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const AreaConScroll: Story = {
  render: () => (
    <ScrollArea className="h-48 w-72 rounded-xl border border-line bg-surface">
      <div className="p-3">
        {DESTINATIONS.map((key) => (
          <div key={key}>
            <p className="type-secondary py-1.5 text-ink">{storyT(key)}</p>
            <Separator />
          </div>
        ))}
      </div>
    </ScrollArea>
  )
};
