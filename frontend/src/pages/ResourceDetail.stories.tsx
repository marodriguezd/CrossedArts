import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../App.tsx';
import { appRoute, demoIdsLoader } from '../stories/harness.ts';

/** ResourceDetail screen: the real `App` at the resource route with the first demo resource selected. */
const meta: Meta<typeof App> = {
  title: 'Pantallas/ResourceDetail',
  component: App,
  loaders: [demoIdsLoader],
  decorators: [appRoute((ids) => `#tab=resource_detail&resourceId=${ids.resourceId ?? ''}`)]
};

export default meta;

type Story = StoryObj<typeof meta>;

export const ResourceDetail: Story = {};
