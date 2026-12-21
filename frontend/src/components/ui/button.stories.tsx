import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from './button.tsx';
import { storyT } from '../../stories/harness.ts';

/** House Button: shadcn structure, house variant record (solid / outline / quiet / danger). */
const meta: Meta<typeof Button> = {
  title: 'Componentes/Button',
  component: Button,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Variantes: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="solid">{storyT('app.retry')}</Button>
      <Button variant="outline">{storyT('app.reloadApp')}</Button>
      <Button variant="quiet">{storyT('app.updateNow')}</Button>
      <Button variant="danger">{storyT('update.restartButton')}</Button>
      <Button variant="solid" disabled>
        {storyT('app.retry')}
      </Button>
    </div>
  )
};

export const Tamanos: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="solid" size="sm">
        {storyT('app.retry')}
      </Button>
      <Button variant="solid" size="md">
        {storyT('app.retry')}
      </Button>
    </div>
  )
};
