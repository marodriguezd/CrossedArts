import type { Meta, StoryObj } from '@storybook/react-vite';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip.tsx';
import { Button } from './button.tsx';
import { storyT } from '../../stories/harness.ts';

/** Tooltip shown open, so the catalog render carries the floating layer too. */
const meta: Meta<typeof Tooltip> = {
  title: 'Componentes/Tooltip',
  component: Tooltip,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Globo: Story = {
  render: () => (
    <div className="flex h-32 items-center justify-center">
      <TooltipProvider>
        <Tooltip defaultOpen>
          <TooltipTrigger asChild>
            <Button variant="outline">{storyT('app.retry')}</Button>
          </TooltipTrigger>
          <TooltipContent>{storyT('app.dbLoadingSub')}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  )
};
