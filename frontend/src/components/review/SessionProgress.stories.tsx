import type { Meta, StoryObj } from '@storybook/react-vite';
import { SessionProgress } from './SessionProgress.ts';
import { storyT } from '../../stories/harness.ts';

/**
 * The review session bar: it announces counts, not percents — the visible
 * counter and the `aria-valuetext` are the same string from one constant,
 * exactly as the session renders it.
 */
const meta: Meta<typeof SessionProgress> = {
  title: 'Componentes/SessionProgress',
  component: SessionProgress,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Sesion: Story = {
  render: () => (
    <div className="grid w-80 gap-4">
      <SessionProgress value={1} max={5} label={storyT('nav.review')} valueText="1 de 5" />
      <SessionProgress value={3} max={5} label={storyT('nav.review')} valueText="3 de 5" />
      <SessionProgress value={5} max={5} label={storyT('nav.review')} valueText="5 de 5" />
    </div>
  )
};
