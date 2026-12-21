import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../App.tsx';
import { appRoute, demoIdsLoader } from '../stories/harness.ts';

/** Dashboard screen: the real `App` at the dashboard route, demo data seeded. */
const meta: Meta<typeof App> = {
  title: 'Pantallas/Dashboard',
  component: App,
  loaders: [demoIdsLoader],
  decorators: [appRoute('#tab=dashboard')]
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Dashboard: Story = {};
