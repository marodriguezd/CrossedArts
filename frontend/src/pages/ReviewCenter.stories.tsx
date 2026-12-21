import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../App.tsx';
import { appRoute, demoIdsLoader } from '../stories/harness.ts';

/**
 * ReviewCenter screen: the real `App` at the review route over the demo
 * flashcards. The second story arrives the way the app itself does when a
 * course is sent to study: resource and mode preselected in the route.
 */
const meta: Meta<typeof App> = {
  title: 'Pantallas/ReviewCenter',
  component: App,
  loaders: [demoIdsLoader]
};

export default meta;

type Story = StoryObj<typeof meta>;

export const CentroDeRepaso: Story = {
  decorators: [appRoute('#tab=review')]
};

export const SesionDesdeUnCurso: Story = {
  decorators: [appRoute((ids) => `#tab=review&studyResourceId=${ids.courseId ?? ''}&studyMode=flashcards`)]
};
