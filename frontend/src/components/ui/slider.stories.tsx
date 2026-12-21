import type { Meta, StoryObj } from '@storybook/react-vite';
import { Slider } from './slider.tsx';
import { Label } from './label.tsx';
import { storyT } from '../../stories/harness.ts';

/** Catalog slider (Radix), as used by the settings and review forms. */
const meta: Meta<typeof Slider> = {
  title: 'Componentes/Slider',
  component: Slider,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Deslizador: Story = {
  render: () => (
    <div className="grid w-80 gap-1.5">
      <Label htmlFor="story-slider-1">{storyT('nav.review')}</Label>
      <Slider id="story-slider-1" defaultValue={[40]} max={100} step={1} />
    </div>
  )
};
