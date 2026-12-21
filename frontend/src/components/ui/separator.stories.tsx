import type { Meta, StoryObj } from '@storybook/react-vite';
import { Separator } from './separator.tsx';
import { storyT } from '../../stories/harness.ts';

/** Divider in both orientations, on the house line token. */
const meta: Meta<typeof Separator> = {
  title: 'Componentes/Separator',
  component: Separator,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Separadores: Story = {
  render: () => (
    <div className="w-80">
      <p className="type-secondary text-ink">{storyT('nav.dashboard')}</p>
      <Separator className="my-3" />
      <p className="type-secondary text-ink">{storyT('nav.library')}</p>
      <div className="mt-4 flex h-5 items-center gap-3">
        <span className="type-secondary text-ink">{storyT('nav.notes')}</span>
        <Separator orientation="vertical" />
        <span className="type-secondary text-ink">{storyT('nav.goals')}</span>
        <Separator orientation="vertical" />
        <span className="type-secondary text-ink">{storyT('nav.settings')}</span>
      </div>
    </div>
  )
};
