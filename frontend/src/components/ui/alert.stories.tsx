import type { Meta, StoryObj } from '@storybook/react-vite';
import { Alert, AlertDescription, AlertTitle } from './alert.tsx';
import { storyT } from '../../stories/harness.ts';

/** House Alert: one component, four tones, all bound to the semantic tokens. */
const meta: Meta<typeof Alert> = {
  title: 'Componentes/Alert',
  component: Alert,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Tonos: Story = {
  render: () => (
    <div className="grid w-96 gap-2">
      <Alert tone="success">{storyT('app.updateNow')}</Alert>
      <Alert tone="info">{storyT('app.dbLoadingSub')}</Alert>
      <Alert tone="warning">{storyT('app.retry')}</Alert>
      <Alert tone="error">{storyT('app.reloadApp')}</Alert>
    </div>
  )
};

export const Compuesta: Story = {
  render: () => (
    <Alert tone="warning" className="w-96">
      <div>
        <AlertTitle>{storyT('app.retry')}</AlertTitle>
        <AlertDescription>{storyT('app.dbLoadingSub')}</AlertDescription>
      </div>
    </Alert>
  )
};
