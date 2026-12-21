import type { Meta, StoryObj } from '@storybook/react-vite';
import { DemoSelectorModal } from './DemoSelectorModal.tsx';

/**
 * The demo-data selector: the real modal with the real preset cards
 * (counts and badges from the preset metadata, copy from the dictionaries).
 * The callbacks are inert — selecting a preset here changes no data.
 */
const meta: Meta<typeof DemoSelectorModal> = {
  title: 'Componentes/DemoSelectorModal',
  component: DemoSelectorModal,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

const inert = {
  isOpen: true,
  onClose: () => undefined,
  onSelectPreset: async () => undefined,
  onResetClean: async () => undefined,
  onRemoveDemoData: async () => undefined
};

export const SinDatos: Story = {
  args: { ...inert, hasExistingData: false, hasDemoData: false }
};

export const ConDatosYDemo: Story = {
  args: { ...inert, hasExistingData: true, hasDemoData: true }
};
