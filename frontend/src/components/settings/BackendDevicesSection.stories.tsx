import type { Meta, StoryObj } from '@storybook/react-vite';
import { BackendDevicesSection } from './BackendDevicesSection.tsx';
import type { BackendClient, BackendDevice } from '../../platform/backend.ts';

/** Named-devices block (V3b): the host-side management surface for
 * device tokens. No live backend exists in the catalog, so each story
 * injects a fake client with the real V3a shapes — the states below
 * are the real block answering them. */

function fakeClient(devices: BackendDevice[]): BackendClient {
  return {
    baseUrl: 'http://127.0.0.1:8000',
    getStatus: () => Promise.reject(new Error('not used in this catalog')),
    getScans: () => Promise.reject(new Error('not used in this catalog')),
    scanNow: () => Promise.reject(new Error('not used in this catalog')),
    importFiles: () => Promise.reject(new Error('not used in this catalog')),
    listDevices: () => Promise.resolve(devices),
    createDevice: (name: string) =>
      Promise.resolve({
        id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
        name,
        createdAt: '2026-12-31T06:30:00+00:00',
        lastUsedAt: null,
        revokedAt: null,
        token: 'ca_dev_storybook0000000000000000000000000000000000000000'
      }),
    revokeDevice: (id: string) =>
      Promise.resolve({
        id,
        name: 'Device',
        createdAt: '2026-12-31T06:30:00+00:00',
        lastUsedAt: null,
        revokedAt: '2026-12-31T06:35:00+00:00'
      }),
    downloadDuplicate: () => Promise.reject(new Error('not used in this catalog')),
    getPlaybackPlan: () => Promise.reject(new Error('not used in this catalog')),
    createPlaybackTicket: () => Promise.reject(new Error('not used in this catalog')),
    reportMediaProgress: () => Promise.reject(new Error('not used in this catalog')),
    uploadToInbox: () => Promise.reject(new Error('not used in this catalog')),
    listInbox: () => Promise.reject(new Error('not used in this catalog')),
    acceptInboxItem: () => Promise.reject(new Error('not used in this catalog')),
    discardInboxItem: () => Promise.reject(new Error('not used in this catalog')),
    syncWrites: () => Promise.reject(new Error('not used in this catalog'))
  };
}

const meta: Meta<typeof BackendDevicesSection> = {
  title: 'Componentes/BackendDevices',
  component: BackendDevicesSection,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

/** Linked host, no device issued yet: the issue form and the empty state. */
export const Vacia: Story = {
  args: { client: fakeClient([]) }
};

/** Two devices: one active and used, one revoked and kept as history. */
export const ConDispositivos: Story = {
  args: {
    client: fakeClient([
      {
        id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
        name: 'Clara’s iPad',
        createdAt: '2026-12-30T18:02:11+00:00',
        lastUsedAt: '2026-12-31T05:58:40+00:00',
        revokedAt: null
      },
      {
        id: '9b2f4b0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b',
        name: 'Old laptop',
        createdAt: '2026-12-28T09:14:03+00:00',
        lastUsedAt: '2026-12-29T21:40:52+00:00',
        revokedAt: '2026-12-30T10:05:19+00:00'
      }
    ])
  }
};

/** Right after issuing: the plain token shows once, with its warning. */
export const TokenRecienEmitido: Story = {
  args: {
    client: fakeClient([
      {
        id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
        name: 'Living room tablet',
        createdAt: '2026-12-31T06:30:00+00:00',
        lastUsedAt: null,
        revokedAt: null
      }
    ]),
    initialIssued: {
      id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
      name: 'Living room tablet',
      createdAt: '2026-12-31T06:30:00+00:00',
      lastUsedAt: null,
      revokedAt: null,
      token: 'ca_dev_storybook0000000000000000000000000000000000000000'
    }
  }
};
