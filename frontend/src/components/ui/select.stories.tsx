import type { Meta, StoryObj } from '@storybook/react-vite';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from './select.tsx';
import { storyT } from '../../stories/harness.ts';

/**
 * Select in the settled house pattern: the items of every content live
 * inside a SelectGroup (the phase-4 skills piece), with a labelled group
 * where the app itself groups.
 */
const meta: Meta<typeof Select> = {
  title: 'Componentes/Select',
  component: Select,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Selector: Story = {
  render: () => (
    <Select defaultValue="dashboard">
      <SelectTrigger className="w-72">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectLabel>{storyT('nav.dashboard')}</SelectLabel>
          <SelectItem value="dashboard">{storyT('nav.dashboard')}</SelectItem>
          <SelectItem value="library">{storyT('nav.library')}</SelectItem>
          <SelectItem value="review">{storyT('nav.review')}</SelectItem>
          <SelectItem value="goals">{storyT('nav.goals')}</SelectItem>
          <SelectItem value="notes">{storyT('nav.notes')}</SelectItem>
          <SelectItem value="settings">{storyT('nav.settings')}</SelectItem>
        </SelectGroup>
      </SelectContent>
    </Select>
  )
};
