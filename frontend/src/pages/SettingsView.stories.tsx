import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../App.tsx';
import { appRoute, demoIdsLoader } from '../stories/harness.ts';

/** Settings screen: the real `App` at the settings route, demo data seeded. */
const meta: Meta<typeof App> = {
  title: 'Pantallas/Settings',
  component: App,
  loaders: [demoIdsLoader],
  decorators: [appRoute('#tab=settings')]
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Settings: Story = {};
