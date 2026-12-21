import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../App.tsx';
import { appRoute, demoIdsLoader } from '../stories/harness.ts';

/** Notes screen: the real `App` at the notes route, demo data seeded. */
const meta: Meta<typeof App> = {
  title: 'Pantallas/Notes',
  component: App,
  loaders: [demoIdsLoader]
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Notas: Story = {
  decorators: [appRoute('#tab=notes')]
};

export const NotaSeleccionada: Story = {
  decorators: [appRoute((ids) => `#tab=notes&noteId=${ids.noteId ?? ''}`)]
};
