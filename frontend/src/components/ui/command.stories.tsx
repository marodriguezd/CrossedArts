import React from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Command, CommandDialog, CommandGroup, CommandInput, CommandItem, CommandList } from './command.tsx';
import { Button } from './button.tsx';
import { storyT } from '../../stories/harness.ts';

/**
 * Command on cmdk with the house layer. The first story is the catalog
 * surface itself (input, groups, items) rendered inline; the second is the
 * working CommandDialog pattern. The app's real palette is a bespoke
 * composition over the same primitives (`components/common/CommandPalette.ts`)
 * and has its own screen story.
 */
const meta: Meta<typeof Command> = {
  title: 'Componentes/Command',
  component: Command,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const EnLinea: Story = {
  render: () => (
    <Command shouldFilter={false} className="max-w-xl rounded-xl border border-line bg-raised shadow-pop">
      <CommandInput placeholder={storyT('shell.searchPlaceholder')} />
      <CommandList>
        <CommandGroup heading={storyT('palette.group.accion')}>
          <CommandItem>{storyT('palette.nav.dashboard')}</CommandItem>
          <CommandItem>{storyT('palette.nav.library')}</CommandItem>
          <CommandItem>{storyT('palette.review')}</CommandItem>
        </CommandGroup>
      </CommandList>
    </Command>
  )
};

export const EnDialogo: Story = {
  render: function Render() {
    const [open, setOpen] = React.useState(false);
    return (
      <>
        <Button variant="outline" onClick={() => setOpen(true)}>
          {storyT('shell.searchPlaceholder')}
        </Button>
        <CommandDialog open={open} onOpenChange={setOpen}>
          <CommandInput placeholder={storyT('shell.searchPlaceholder')} />
          <CommandList>
            <CommandGroup heading={storyT('palette.group.accion')}>
              <CommandItem>{storyT('palette.nav.dashboard')}</CommandItem>
              <CommandItem>{storyT('palette.nav.settings')}</CommandItem>
            </CommandGroup>
          </CommandList>
        </CommandDialog>
      </>
    );
  }
};
