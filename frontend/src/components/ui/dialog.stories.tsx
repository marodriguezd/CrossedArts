import React from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from './dialog.tsx';
import { Button } from './button.tsx';
import { storyT } from '../../stories/harness.ts';

/**
 * Dialog on the Radix primitives with the house layer. The first story is
 * the working pattern (trigger, focus trap, Escape); the second opens
 * already mounted so the catalog render shows the surface itself.
 */
const meta: Meta<typeof Dialog> = {
  title: 'Componentes/Dialog',
  component: Dialog,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const ConDisparador: Story = {
  render: () => (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="solid">{storyT('update.restartButton')}</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{storyT('update.restartConfirmTitle')}</DialogTitle>
          <DialogDescription>{storyT('update.restartConfirmBody')}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline">{storyT('notes.cancel')}</Button>
          <Button variant="solid">{storyT('update.restartButton')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
};

const Abierto: React.FC = () => {
  const [open, setOpen] = React.useState(true);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{storyT('update.restartConfirmTitle')}</DialogTitle>
          <DialogDescription>{storyT('update.restartConfirmBody')}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline">{storyT('notes.cancel')}</Button>
          <Button variant="solid">{storyT('update.restartButton')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export const YaAbierto: Story = {
  render: () => <Abierto />
};
