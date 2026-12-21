import type { Meta, StoryObj } from '@storybook/react-vite';
import { HubPairing } from './HubPairing.tsx';

/**
 * HubPairing is a top-level screen, not a widget: in hub mode it replaces
 * the whole app when no pairing token exists yet (App renders it instead of
 * the error card). Here it stands alone with a pairing function that accepts
 * any six-digit code, so the screen can be reviewed without a live hub.
 */
const meta: Meta<typeof HubPairing> = {
  title: 'Pantallas/HubPairing',
  component: HubPairing,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Emparejamiento: Story = {
  args: {
    onPaired: () => undefined,
    onPair: async () => undefined
  }
};
