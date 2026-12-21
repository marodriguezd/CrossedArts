import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../App.tsx';
import { appRoute, demoIdsLoader } from '../stories/harness.ts';

/**
 * CourseDetail screen: the real `App` at the course route with the first
 * demo course selected. The second story opens that course at its first
 * lesson, which is where CourseDetail mounts the LessonWorkspace.
 */
const meta: Meta<typeof App> = {
  title: 'Pantallas/CourseDetail',
  component: App,
  loaders: [demoIdsLoader]
};

export default meta;

type Story = StoryObj<typeof meta>;

export const DetalleDelCurso: Story = {
  decorators: [appRoute((ids) => `#tab=course_detail&courseId=${ids.courseId ?? ''}`)]
};

export const LessonWorkspace: Story = {
  decorators: [appRoute((ids) => `#tab=course_detail&courseId=${ids.courseId ?? ''}&lessonId=${ids.lessonId ?? ''}`)]
};
