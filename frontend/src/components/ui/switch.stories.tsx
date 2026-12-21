import React from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Switch } from './switch.tsx';
import { Label } from './label.tsx';
import { storyT } from '../../stories/harness.ts';

/** Toggle switch, the catalog form of every boolean setting in the app. */
const meta: Meta<typeof Switch> = {
  title: 'Componentes/Switch',
  component: Switch,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

const Interruptor: React.FC = () => {
  const [on, setOn] = React.useState(true);
  return (
    <div className="flex items-center gap-3">
      <Switch id="story-switch-1" checked={on} onCheckedChange={setOn} />
      <Label htmlFor="story-switch-1">{storyT('nav.settings')}</Label>
    </div>
  );
};

export const Estados: Story = {
  render: () => (
    <div className="grid gap-4">
      <Interruptor />
      <div className="flex items-center gap-3">
        <Switch id="story-switch-2" checked={false} disabled />
        <Label htmlFor="story-switch-2">{storyT('nav.settings')}</Label>
      </div>
    </div>
  )
};
