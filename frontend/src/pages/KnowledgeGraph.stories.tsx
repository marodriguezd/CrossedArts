import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../App.tsx';
import { appRoute, demoIdsLoader } from '../stories/harness.ts';

/** KnowledgeGraph screen: the real `App` at the graph route, demo data seeded. */
const meta: Meta<typeof App> = {
  title: 'Pantallas/KnowledgeGraph',
  component: App,
  loaders: [demoIdsLoader],
  decorators: [appRoute('#tab=graph')]
};

export default meta;

type Story = StoryObj<typeof meta>;

export const KnowledgeGraph: Story = {};
