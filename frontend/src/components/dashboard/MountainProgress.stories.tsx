import type { Meta, StoryObj } from '@storybook/react-vite';
import { MountainProgress } from './MountainProgress.tsx';

/**
 * MountainProgress is an identity invariant of CrossedArts: the trail, the
 * milestones and the geometry render exactly as the component ships them.
 * The stories drive it with its precomputed-progress prop, the same input
 * the scoped views pass.
 */
const meta: Meta<typeof MountainProgress> = {
  title: 'Componentes/MountainProgress',
  component: MountainProgress,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Inicio: Story = { args: { progress: 0 } };
export const UnTercio: Story = { args: { progress: 33 } };
export const TresCuartos: Story = { args: { progress: 75 } };
export const Cima: Story = { args: { progress: 100 } };
