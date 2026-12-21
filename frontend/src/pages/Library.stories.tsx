import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../App.tsx';
import { appRoute, demoIdsLoader } from '../stories/harness.ts';

/** Library screen: the real `App` at the library route, demo data seeded. */
const meta: Meta<typeof App> = {
  title: 'Pantallas/Library',
  component: App,
  loaders: [demoIdsLoader],
  decorators: [appRoute('#tab=library')]
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Library: Story = {};
