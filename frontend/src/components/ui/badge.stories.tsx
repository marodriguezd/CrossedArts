import type { Meta, StoryObj } from '@storybook/react-vite';
import { Badge } from './badge.tsx';
import { storyT } from '../../stories/harness.ts';

/** House Badge: one component, six tones, all bound to the semantic tokens. */
const meta: Meta<typeof Badge> = {
  title: 'Componentes/Badge',
  component: Badge,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Tonos: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      <Badge tone="neutral">{storyT('nav.dashboard')}</Badge>
      <Badge tone="accent">Demo</Badge>
      <Badge tone="success">{storyT('nav.goals')}</Badge>
      <Badge tone="warning">{storyT('nav.review')}</Badge>
      <Badge tone="info">{storyT('nav.notes')}</Badge>
      <Badge tone="error">{storyT('nav.settings')}</Badge>
    </div>
  )
};
