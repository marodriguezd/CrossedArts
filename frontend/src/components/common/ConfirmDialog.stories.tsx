import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { storyT } from '../../stories/harness.ts';

/**
 * The house confirmation layer (shadcn Dialog underneath, the app's own
 * API): copy comes from the dictionaries, as in its real callers.
 */
const meta: Meta<typeof ConfirmDialog> = {
  title: 'Componentes/ConfirmDialog',
  component: ConfirmDialog,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Confirmacion: Story = {
  args: {
    isOpen: true,
    title: storyT('update.restartConfirmTitle'),
    consequence: storyT('update.restartConfirmBody'),
    confirmLabel: storyT('update.restartButton'),
    cancelLabel: storyT('notes.cancel'),
    tone: 'default',
    onConfirm: () => undefined,
    onCancel: () => undefined
  }
};

export const TonoPeligro: Story = {
  args: {
    isOpen: true,
    title: storyT('update.restartConfirmTitle'),
    consequence: storyT('update.restartConfirmBody'),
    confirmLabel: storyT('update.restartButton'),
    cancelLabel: storyT('notes.cancel'),
    tone: 'danger',
    onConfirm: () => undefined,
    onCancel: () => undefined
  }
};
