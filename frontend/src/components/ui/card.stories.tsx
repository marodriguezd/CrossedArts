import type { Meta, StoryObj } from '@storybook/react-vite';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from './card.tsx';
import { Button } from './button.tsx';
import { storyT } from '../../stories/harness.ts';

/** House Card: the Panel surface with the full shadcn composition. */
const meta: Meta<typeof Card> = {
  title: 'Componentes/Card',
  component: Card,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

export const Compuesta: Story = {
  render: () => (
    <Card className="w-96 p-5">
      <CardHeader>
        <CardTitle>{storyT('nav.dashboard')}</CardTitle>
        <CardDescription>{storyT('app.dbLoadingSub')}</CardDescription>
      </CardHeader>
      <CardContent>
        <p className="type-secondary text-muted">{storyT('app.dbLoadingSub')}</p>
      </CardContent>
      <CardFooter>
        <Button variant="outline">{storyT('notes.newNote')}</Button>
      </CardFooter>
    </Card>
  )
};

export const Simple: Story = {
  render: () => (
    <Card className="w-96 p-4">
      <p className="type-secondary text-muted">{storyT('app.dbLoadingSub')}</p>
    </Card>
  )
};
