import type { Meta, StoryObj } from '@storybook/react-vite';
import { Progress } from './progress.tsx';
import { storyT } from '../../stories/harness.ts';

/** shadcn Progress root on the house tokens; the value reaches the Radix root (the pass-4 fix). */
const meta: Meta<typeof Progress> = {
  title: 'Componentes/Progress',
  component: Progress,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Valores: Story = {
  render: () => (
    <div className="grid w-80 gap-4">
      <Progress value={0} aria-label={storyT('nav.library')} />
      <Progress value={33} aria-label={storyT('nav.library')} />
      <Progress value={66} aria-label={storyT('nav.library')} />
      <Progress value={100} aria-label={storyT('nav.library')} />
    </div>
  )
};
