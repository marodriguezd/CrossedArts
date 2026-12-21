import type { Meta, StoryObj } from '@storybook/react-vite';
import { Textarea } from './textarea.tsx';
import { Label } from './label.tsx';
import { storyT } from '../../stories/harness.ts';

/** Multiline text field on the house tokens. */
const meta: Meta<typeof Textarea> = {
  title: 'Componentes/Textarea',
  component: Textarea,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const AreaDeTexto: Story = {
  render: () => (
    <div className="grid w-96 gap-1.5">
      <Label htmlFor="story-textarea-1">{storyT('nav.notes')}</Label>
      <Textarea id="story-textarea-1" rows={4} defaultValue={storyT('app.dbLoadingSub')} />
    </div>
  )
};
