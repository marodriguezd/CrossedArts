import type { Meta, StoryObj } from '@storybook/react-vite';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs.tsx';
import { storyT } from '../../stories/harness.ts';

/** Tabs on the house tokens, with one panel per destination. */
const meta: Meta<typeof Tabs> = {
  title: 'Componentes/Tabs',
  component: Tabs,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Pestanias: Story = {
  render: () => (
    <Tabs defaultValue="dashboard" className="w-96">
      <TabsList>
        <TabsTrigger value="dashboard">{storyT('nav.dashboard')}</TabsTrigger>
        <TabsTrigger value="library">{storyT('nav.library')}</TabsTrigger>
        <TabsTrigger value="notes">{storyT('nav.notes')}</TabsTrigger>
      </TabsList>
      <TabsContent value="dashboard">
        <p className="type-secondary text-muted">{storyT('app.dbLoadingSub')}</p>
      </TabsContent>
      <TabsContent value="library">
        <p className="type-secondary text-muted">{storyT('app.dbLoadingSub')}</p>
      </TabsContent>
      <TabsContent value="notes">
        <p className="type-secondary text-muted">{storyT('app.dbLoadingSub')}</p>
      </TabsContent>
    </Tabs>
  )
};
