import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from './App.tsx';
import { appRoute, demoIdsLoader } from './stories/harness.ts';

/**
 * The full application frame: the real `Shell` (sidebar, mobile drawer,
 * command palette wiring) around the dashboard, booted by the preview
 * harness over the seeded demo database. Every other screen story is this
 * same real `App` pointed at another route.
 */
const meta: Meta<typeof App> = {
  title: 'Pantallas/App',
  component: App,
  loaders: [demoIdsLoader],
  decorators: [appRoute('#tab=dashboard')]
};

export default meta;

type Story = StoryObj<typeof meta>;

export const AplicacionCompleta: Story = {};
