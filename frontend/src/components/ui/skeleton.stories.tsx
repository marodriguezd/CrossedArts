import type { Meta, StoryObj } from '@storybook/react-vite';
import { Skeleton } from './skeleton.tsx';

/** Loading placeholder, composed the way the list views compose it. */
const meta: Meta<typeof Skeleton> = {
  title: 'Componentes/Skeleton',
  component: Skeleton,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Esqueleto: Story = {
  render: () => (
    <div className="grid w-80 gap-3">
      <Skeleton className="h-6 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
      <Skeleton className="h-24 w-full" />
    </div>
  )
};
