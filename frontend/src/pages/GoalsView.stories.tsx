import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../App.tsx';
import { appRoute, demoIdsLoader } from '../stories/harness.ts';

/** Goals screen: the real `App` at the goals route, demo data seeded. */
const meta: Meta<typeof App> = {
  title: 'Pantallas/Goals',
  component: App,
  loaders: [demoIdsLoader]
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Metas: Story = {
  decorators: [appRoute('#tab=goals')]
};

export const MetaSeleccionada: Story = {
  decorators: [appRoute((ids) => `#tab=goals&goalId=${ids.goalId ?? ''}`)]
};
