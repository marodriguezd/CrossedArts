import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../App.tsx';
import { appRoute, demoIdsLoader } from '../stories/harness.ts';

/** FocusToday (Hoy) screen: the real `App` at the focus route, demo data seeded. */
const meta: Meta<typeof App> = {
  title: 'Pantallas/FocusToday',
  component: App,
  loaders: [demoIdsLoader],
  decorators: [appRoute('#tab=focus')]
};

export default meta;

type Story = StoryObj<typeof meta>;

export const FocusToday: Story = {};
