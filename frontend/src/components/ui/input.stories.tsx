import type { Meta, StoryObj } from '@storybook/react-vite';
import { Input } from './input.tsx';
import { Label } from './label.tsx';
import { storyT } from '../../stories/harness.ts';

/** Text input on the house tokens, shown bare, labelled and disabled. */
const meta: Meta<typeof Input> = {
  title: 'Componentes/Input',
  component: Input,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const CampoDeTexto: Story = {
  render: () => (
    <div className="grid w-80 gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor="story-input-1">{storyT('nav.library')}</Label>
        <Input id="story-input-1" placeholder={storyT('ui.searchPlaceholder')} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="story-input-2">{storyT('nav.notes')}</Label>
        <Input id="story-input-2" defaultValue={storyT('notes.newNote')} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="story-input-3">{storyT('nav.settings')}</Label>
        <Input id="story-input-3" placeholder={storyT('ui.searchPlaceholder')} disabled />
      </div>
    </div>
  )
};
