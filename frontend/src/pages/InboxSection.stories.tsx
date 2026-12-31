import type { Meta, StoryObj } from '@storybook/react-vite';
import { BackendError, type BackendClient, type BackendInboxItem } from '../platform/backend.ts';
import { createMemoryWriteQueueStore, type WriteQueueStore } from '../platform/writeQueue.ts';
import { InboxSection } from './InboxSection.tsx';

/** «Bandeja de entrada» blocks (V6b): send to the host, the queued
 * writes and the host inbox review, inside the import section. No
 * live backend exists in the catalog, so each story injects a fake
 * client (real V6a shapes) and an in-memory write-queue store — the
 * states below are the real blocks answering them. */

const INBOX_ITEMS: BackendInboxItem[] = [
  { device: 'claras-ipad', file: 'lesson-12.mp4', size: 734003200, uploadedAt: '2026-12-31T09:12:00+00:00' },
  { device: 'host', file: 'harmony-notes.pdf', size: 245760, uploadedAt: '2026-12-31T09:15:00+00:00' }
];

function fakeClient(behavior: 'empty' | 'items' | 'not-local'): BackendClient {
  const unused = () => Promise.reject(new Error('not used in this catalog'));
  return {
    baseUrl: 'http://127.0.0.1:8000',
    getStatus: unused,
    getScans: unused,
    scanNow: unused,
    importFiles: unused,
    listDevices: unused,
    createDevice: unused,
    revokeDevice: unused,
    downloadDuplicate: unused,
    getPlaybackPlan: unused,
    createPlaybackTicket: unused,
    reportMediaProgress: unused,
    uploadToInbox: (files) => Promise.resolve({ device: 'this-device', landed: files.map((file) => file.name) }),
    listInbox:
      behavior === 'not-local'
        ? () =>
            Promise.reject(
              new BackendError('Device management is only available on the host itself.', {
                status: 403,
                code: 'DEVICE_MANAGEMENT_LOCAL_ONLY'
              })
            )
        : () => Promise.resolve(behavior === 'items' ? INBOX_ITEMS : []),
    acceptInboxItem: (device, file, folder) =>
      Promise.resolve({
        device,
        file,
        folder,
        landedAs: file,
        scan: { discovered: 3, created: 1, updated: 0, alreadyKnown: 2, errors: [], warnings: [] },
        scanError: null
      }),
    discardInboxItem: () => Promise.resolve(),
    syncWrites: () => Promise.resolve([])
  } as BackendClient;
}

function queueWithPending(): WriteQueueStore {
  return createMemoryWriteQueueStore({
    writes: [
      {
        kind: 'progress',
        mediaAssetId: 'asset-1',
        position: 342,
        duration: 600,
        updatedAt: '2026-12-31T08:58:00.000Z',
        deviceName: null
      },
      {
        kind: 'progress',
        mediaAssetId: 'asset-2',
        position: 87,
        duration: 240,
        updatedAt: '2026-12-31T09:03:00.000Z',
        deviceName: null
      }
    ],
    dropped: 0
  });
}

const meta: Meta<typeof InboxSection> = {
  title: 'Componentes/InboxSection',
  component: InboxSection,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

/** Tray empty and queue empty: the section at rest. */
export const BandejaVacia: Story = {
  args: { client: fakeClient('empty') }
};

/** Two uploads waiting for review, with their accept/discard
 * controls and the per-file folder field. */
export const ConEnvios: Story = {
  args: { client: fakeClient('items') }
};

/** The review list asked from the LAN: the host answers 403 and the
 * block says so, without offering controls. */
export const NoLocal: Story = {
  args: { client: fakeClient('not-local') }
};

/** Two progress marks still waiting for the host: the queue block
 * counts them (the story's fake answers the opening flush with no
 * verdicts, so they stay). */
export const ColaConPendientes: Story = {
  args: { client: fakeClient('empty'), writeQueueStore: queueWithPending() }
};
