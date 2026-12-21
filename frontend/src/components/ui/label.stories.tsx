import type { Meta, StoryObj } from '@storybook/react-vite';
import { Label } from './label.tsx';
import { Input } from './input.tsx';
import { storyT } from '../../stories/harness.ts';

/** Form label, bound to its field the way the settings forms bind it. */
const meta: Meta<typeof Label> = {
  title: 'Componentes/Label',
  component: Label,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Etiqueta: Story = {
  render: () => (
    <div className="grid w-80 gap-1.5">
      <Label htmlFor="story-label-1">{storyT('nav.settings')}</Label>
      <Input id="story-label-1" placeholder={storyT('ui.searchPlaceholder')} />
    </div>
  )
};
