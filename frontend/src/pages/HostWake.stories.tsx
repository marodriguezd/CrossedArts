import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { BackendError, type BackendClient, type BackendLibraryStatus } from '../platform/backend.ts';
import type { HostWakeBridge } from '../platform/hostWake.ts';
import { HostWake } from './HostWake.tsx';

/** «El anfitrión parece dormido» (V7b): the wake offer of the
 * duplicate browse. No live backend exists in the catalog, so each
 * story injects a fake client: the host either never answers (the
 * offer), answers after a few polls (the wake-up), or answers fine
 * (nothing to offer). The learned MAC is injected too — in the app
 * it comes from localStorage, learned from an earlier status. */

const LEARNED_MAC = 'aa:bb:cc:dd:ee:ff';

const awakeStatus: BackendLibraryStatus = {
  libraryRoot: '/home/user/CrossedArts/library',
  watching: true,
  lastScanAt: null,
  lastScan: null,
  lastError: null,
  wakeMac: LEARNED_MAC
};

function fakeClient(behavior: 'down' | 'wakes' | 'up'): BackendClient {
  const unused = () => Promise.reject(new Error('not used in this catalog'));
  let statusCalls = 0;
  return {
    baseUrl: 'http://pc-home:8000',
    getStatus: async () => {
      statusCalls += 1;
      // 'wakes': the arrival probe and the first wait poll still
      // fail; the host answers from the second poll on.
      if (behavior === 'down' || (behavior === 'wakes' && statusCalls < 3)) {
        throw new BackendError('Network error', { status: null });
      }
      return awakeStatus;
    },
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
    uploadToInbox: unused,
    listInbox: unused,
    acceptInboxItem: unused,
    discardInboxItem: unused,
    syncWrites: unused
  };
}

const recordingBridge: HostWakeBridge = {
  wakeHost: async () => {}
};

const meta: Meta<typeof HostWake> = {
  title: 'Componentes/HostWake',
  component: HostWake,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

/** The host does not answer and its MAC was learned while it was
 * awake: the offer appears, with the wake action. */
export const DormidoConMac: Story = {
  args: {
    client: fakeClient('down'),
    readWakeMac: () => LEARNED_MAC,
    wakeBridge: recordingBridge
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByRole('button')).toBeTruthy());
    expect(canvasElement.querySelector('[data-variant="warning"]')).not.toBeNull();
  }
};

/** After the tap, the wait: the packet went out (this story's
 * bridge is the desktop shell's) and the view polls the host's
 * status without any promise about when it will answer. */
export const EsperandoRespuesta: Story = {
  args: {
    client: fakeClient('down'),
    readWakeMac: () => LEARNED_MAC,
    wakeBridge: recordingBridge,
    pollIntervalMs: 1_000,
    pollTimeoutMs: 60_000
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByRole('button')).toBeTruthy());
    await userEvent.click(canvas.getByRole('button'));
    await waitFor(() => expect(canvasElement.querySelector('[data-variant="info"]')).not.toBeNull());
  }
};

/** The host wakes during the wait: the view announces it, and the
 * browse refreshes its playback actions (the `onAwake` wiring). */
export const Desperto: Story = {
  args: {
    client: fakeClient('wakes'),
    readWakeMac: () => LEARNED_MAC,
    wakeBridge: recordingBridge,
    pollIntervalMs: 50,
    pollTimeoutMs: 5_000
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByRole('button')).toBeTruthy());
    await userEvent.click(canvas.getByRole('button'));
    await waitFor(() => expect(canvasElement.querySelector('[data-variant="success"]')).not.toBeNull());
  }
};

/** A web shell cannot send the magic packet: after the tap the
 * view says so plainly — and keeps watching anyway, in case
 * someone wakes the host by hand. */
export const CarcasaSinSoporte: Story = {
  args: {
    client: fakeClient('down'),
    readWakeMac: () => LEARNED_MAC,
    wakeBridge: null,
    pollIntervalMs: 1_000,
    pollTimeoutMs: 60_000
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByRole('button')).toBeTruthy());
    await userEvent.click(canvas.getByRole('button'));
    await waitFor(() => expect(canvasElement.querySelector('[data-variant="info"]')).not.toBeNull());
  }
};

/** No MAC was ever learned: the host is just as asleep, but there
 * is nothing honest to offer — the component renders nothing. */
export const SinMacNoAparece: Story = {
  args: {
    client: fakeClient('down'),
    readWakeMac: () => null,
    wakeBridge: recordingBridge
  },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('[data-slot="alert"]')).toBeNull());
    expect(canvasElement.querySelector('button')).toBeNull();
  }
};
