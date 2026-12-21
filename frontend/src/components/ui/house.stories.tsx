import React from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { BookOpen } from 'lucide-react';
import { Chip, EmptyState, EntityIcon, InlineStatus, Kbd, Panel, SearchInput, SectionHeading } from './index.tsx';
import { Button } from './button.tsx';
import { storyT } from '../../stories/harness.ts';

/**
 * The house components that live in `ui/index.tsx` and `ui/primitives.ts`:
 * no shadcn counterpart, kept because the app uses them everywhere. One
 * story per component, each with the props its real callers pass.
 */
const meta: Meta = {
  title: 'Componentes/House',
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj;

export const Chips: Story = {
  render: () => (
    <div className="flex flex-wrap gap-2">
      <Chip>{storyT('nav.library')}</Chip>
      <Chip active>{storyT('nav.review')}</Chip>
      <Chip>{storyT('nav.notes')}</Chip>
    </div>
  )
};

const Buscador: React.FC = () => {
  const [value, setValue] = React.useState('');
  return <SearchInput value={value} onChange={setValue} label={storyT('nav.library')} className="w-80" />;
};

export const Busqueda: Story = {
  render: () => <Buscador />
};

export const EstadoVacio: Story = {
  render: () => (
    <EmptyState
      icon={<BookOpen size={28} aria-hidden="true" />}
      title={storyT('nav.library')}
      hint={storyT('app.dbLoadingSub')}
      action={<Button variant="solid">{storyT('notes.newNote')}</Button>}
    />
  )
};

export const EstadosEnLinea: Story = {
  render: () => (
    <div className="grid w-96 gap-2">
      <InlineStatus tone="success">{storyT('app.updateNow')}</InlineStatus>
      <InlineStatus tone="info">{storyT('app.dbLoadingSub')}</InlineStatus>
      <InlineStatus tone="warning">{storyT('app.retry')}</InlineStatus>
      <InlineStatus tone="error">{storyT('app.reloadApp')}</InlineStatus>
    </div>
  )
};

export const PanelYEncabezado: Story = {
  render: () => (
    <Panel className="w-96 p-4">
      <SectionHeading
        title={storyT('nav.dashboard')}
        description={storyT('app.dbLoadingSub')}
        action={<Button variant="outline">{storyT('notes.newNote')}</Button>}
      />
      <p className="type-secondary text-muted">{storyT('app.dbLoadingSub')}</p>
    </Panel>
  )
};

export const Teclas: Story = {
  render: () => (
    <div className="flex items-center gap-2">
      <Kbd>Ctrl</Kbd>
      <Kbd>K</Kbd>
    </div>
  )
};

export const IconosDeEntidad: Story = {
  render: () => (
    <div className="flex items-center gap-4 text-accent">
      <EntityIcon type="course" size={22} />
      <EntityIcon type="book" size={22} />
      <EntityIcon type="module" size={22} />
      <EntityIcon type="lesson" size={22} />
      <EntityIcon type="note" size={22} />
      <EntityIcon type="practice" size={22} />
      <EntityIcon type="concept" size={22} />
      <EntityIcon type="resource" size={22} />
    </div>
  )
};
