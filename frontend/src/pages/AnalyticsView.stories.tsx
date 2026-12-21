import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../App.tsx';
import { appRoute, demoIdsLoader } from '../stories/harness.ts';

/** Analytics screen: the real `App` at the analytics route, demo data seeded. */
const meta: Meta<typeof App> = {
  title: 'Pantallas/Analytics',
  component: App,
  loaders: [demoIdsLoader],
  decorators: [appRoute('#tab=analytics')]
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Analytics: Story = {};
