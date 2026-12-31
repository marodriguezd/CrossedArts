import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../App.tsx';
import { appRoute, demoIdsLoader } from '../stories/harness.ts';
import { duplicateStore } from '../platform/duplicate.ts';
import { duplicateFixturePackage } from './DuplicateSection.stories.tsx';

/** DuplicateBrowse screen («Copia ligera», V4b): the real `App` at
 * the duplicate route. The copy lives in the module's own IndexedDB
 * store, so each story's loader seeds (or clears) the real store
 * before the app boots the view — the states below are the real
 * read-only browse over a real V4a-shaped package. */

const seedCopyLoader = async (): Promise<Record<string, never>> => {
  await duplicateStore.save({
    bytes: duplicateFixturePackage(),
    savedAt: new Date('2026-12-31T08:15:00').getTime()
  });
  return {};
};

const clearCopyLoader = async (): Promise<Record<string, never>> => {
  await duplicateStore.clear();
  return {};
};

const meta: Meta<typeof App> = {
  title: 'Pantallas/DuplicateBrowse',
  component: App,
  loaders: [demoIdsLoader],
  decorators: [appRoute('#tab=duplicate')]
};

export default meta;

type Story = StoryObj<typeof meta>;

/** A copy on this device: courses and books with covers, lesson
 * structure, per-asset progress and subtitle marks, labelled with
 * the copy's date. */
export const Hojeo: Story = {
  loaders: [seedCopyLoader, demoIdsLoader]
};

/** No copy saved: the view explains where to get one. */
export const SinCopia: Story = {
  loaders: [clearCopyLoader, demoIdsLoader]
};
