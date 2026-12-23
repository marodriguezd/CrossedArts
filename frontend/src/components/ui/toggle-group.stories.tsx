import React from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { ToggleGroup, ToggleGroupItem } from './toggle-group.tsx';
import { storyT } from '../../stories/harness.ts';

/** Option sets (2–7 choices): one ToggleGroup per set, never a loop of
 * buttons with manual active state. (Unparameterized Meta, as in
 * house.stories: the Radix single/multiple union collapses Storybook's
 * args typing to never.) */
const meta: Meta = {
  title: 'Componentes/ToggleGroup',
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj;

const Metrica: React.FC = () => {
  const [metric, setMetric] = React.useState('minutes');
  return (
    <ToggleGroup
      type="single"
      value={metric}
      onValueChange={(value) => {
        if (value) setMetric(value);
      }}
      aria-label={storyT('analytics.metricLabel')}
      className="rounded-lg border border-line bg-canvas p-0.5"
    >
      <ToggleGroupItem value="minutes" className="min-h-[44px]">
        {storyT('analytics.minutesBtn')}
      </ToggleGroupItem>
      <ToggleGroupItem value="reviews" className="min-h-[44px]">
        {storyT('analytics.itemsBtn')}
      </ToggleGroupItem>
    </ToggleGroup>
  );
};

const Dificultad: React.FC = () => {
  const [difficulty, setDifficulty] = React.useState('medium');
  return (
    <ToggleGroup
      type="single"
      value={difficulty}
      onValueChange={(value) => {
        if (value) setDifficulty(value);
      }}
      variant="solid"
      aria-label={storyT('study.difficulty.medium')}
      className="grid w-80 grid-cols-3 rounded-xl border border-line bg-canvas p-1"
    >
      {(['easy', 'medium', 'hard'] as const).map((d) => (
        <ToggleGroupItem key={d} value={d} className="capitalize">
          {storyT(`study.difficulty.${d}`)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
};

const Pildoras: React.FC = () => {
  const [range, setRange] = React.useState('7d');
  return (
    <ToggleGroup
      type="single"
      value={range}
      onValueChange={(value) => {
        if (value) setRange(value);
      }}
      variant="pill"
      size="sm"
      aria-label={storyT('dashboard.rangeLabel')}
      className="gap-1.5"
    >
      <ToggleGroupItem value="7d" className="min-h-[44px]">
        {storyT('dashboard.range7')}
      </ToggleGroupItem>
      <ToggleGroupItem value="30d" className="min-h-[44px]">
        {storyT('dashboard.range30')}
      </ToggleGroupItem>
      <ToggleGroupItem value="all" className="min-h-[44px]">
        {storyT('dashboard.rangeAll')}
      </ToggleGroupItem>
    </ToggleGroup>
  );
};

export const Segmentos: Story = {
  render: () => (
    <div className="grid gap-6">
      <Metrica />
      <Dificultad />
      <Pildoras />
    </div>
  )
};
