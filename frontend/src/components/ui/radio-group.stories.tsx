import React from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Moon, Sun } from 'lucide-react';
import { RadioGroup, RadioGroupItem } from './radio-group.tsx';
import { Label } from './label.tsx';
import { storyT } from '../../stories/harness.ts';

/** Persisted exclusive choices: real radio semantics (one checked item,
 * roving focus, arrow keys) in the house's two shapes. */
const meta: Meta<typeof RadioGroup> = {
  title: 'Componentes/RadioGroup',
  component: RadioGroup,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

const Modos: React.FC = () => {
  const [mode, setMode] = React.useState('merge');
  return (
    <RadioGroup value={mode} onValueChange={setMode} className="gap-2" aria-label={storyT('merge.modeLabel')}>
      {(['add-only', 'merge', 'replace'] as const).map((value) => (
        <div key={value} className="flex items-start gap-2">
          <RadioGroupItem id={`story-mode-${value}`} value={value} className="mt-0.5" />
          <Label
            htmlFor={`story-mode-${value}`}
            className="block cursor-pointer text-meta font-normal leading-normal text-muted"
          >
            <span className="block font-medium text-ink">
              {storyT(
                value === 'add-only' ? 'merge.modeAddOnly' : value === 'merge' ? 'merge.modeMerge' : 'merge.modeReplace'
              )}
            </span>
            <span className="block">
              {storyT(
                value === 'add-only'
                  ? 'merge.modeAddOnlyDesc'
                  : value === 'merge'
                    ? 'merge.modeMergeDesc'
                    : 'merge.modeReplaceDesc'
              )}
            </span>
          </Label>
        </div>
      ))}
    </RadioGroup>
  );
};

const Tema: React.FC = () => {
  const [theme, setTheme] = React.useState('light');
  return (
    <RadioGroup
      value={theme}
      onValueChange={setTheme}
      aria-label={storyT('settings.theme.label')}
      className="inline-flex gap-0 rounded-lg border border-line bg-canvas p-1"
    >
      <RadioGroupItem variant="segment" value="light">
        <Sun size={14} aria-hidden="true" />
        <span>{storyT('settings.theme.light')}</span>
      </RadioGroupItem>
      <RadioGroupItem variant="segment" value="dark">
        <Moon size={14} aria-hidden="true" />
        <span>{storyT('settings.theme.dark')}</span>
      </RadioGroupItem>
    </RadioGroup>
  );
};

export const Formas: Story = {
  render: () => (
    <div className="grid gap-6">
      <Modos />
      <Tema />
    </div>
  )
};
