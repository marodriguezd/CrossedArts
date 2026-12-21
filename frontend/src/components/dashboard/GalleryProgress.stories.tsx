import type { Meta, StoryObj } from '@storybook/react-vite';
import { GalleryProgress } from './GalleryProgress.ts';
import { storyT } from '../../stories/harness.ts';

/** The gallery card bar: value and ARIA from the one clamped source (`resolveProgress`). */
const meta: Meta<typeof GalleryProgress> = {
  title: 'Componentes/GalleryProgress',
  component: GalleryProgress,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Valores: Story = {
  render: () => (
    <div className="grid w-80 gap-4">
      <GalleryProgress value={0} label={storyT('nav.library')} />
      <GalleryProgress value={33} label={storyT('nav.library')} />
      <GalleryProgress value={100} label={storyT('nav.library')} />
    </div>
  )
};
