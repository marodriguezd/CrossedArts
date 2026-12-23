import type { Meta, StoryObj } from '@storybook/react-vite';
import { BookOpen } from 'lucide-react';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from './empty.tsx';
import { Button } from './button.tsx';
import { storyT } from '../../stories/harness.ts';

/** House Empty: the EmptyState layout with the full shadcn composition. */
const meta: Meta<typeof Empty> = {
  title: 'Componentes/Empty',
  component: Empty,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Completo: Story = {
  render: () => (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <BookOpen size={28} aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{storyT('nav.library')}</EmptyTitle>
        <EmptyDescription>{storyT('app.dbLoadingSub')}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="solid">{storyT('notes.newNote')}</Button>
      </EmptyContent>
    </Empty>
  )
};

export const SoloTitulo: Story = {
  render: () => (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{storyT('nav.library')}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  )
};
