import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { BackendError, type BackendClient, type BackendPlaybackPlan } from '../platform/backend.ts';
import type { DuplicateAsset, DuplicateProgress } from '../platform/duplicate.ts';
import { HostPlayback } from './HostPlayback.tsx';

/** «Ver en el anfitrión» (V5b): the host-playback action of the
 * duplicate browse. No live backend exists in the catalog, so each
 * story injects a fake client answering with real V5a shapes; the
 * play step presses the action so the catalog shows the state AFTER
 * the plan round-trip, which is the state that matters. */

const videoAsset: DuplicateAsset = {
  id: 'asset-1',
  resourceId: 'course-1',
  lessonId: 'les-1',
  mediaType: 'video',
  filePath: 'cooking/lesson-1.mkv',
  fileName: 'lesson-1.mkv',
  fileSize: 456789,
  mimeType: 'video/x-matroska',
  createdAt: '2026-12-01T10:05:00+00:00'
};

const assetProgress: DuplicateProgress = {
  mediaAssetId: 'asset-1',
  lastPosition: 30,
  duration: 120,
  isWatched: false,
  updatedAt: '2026-12-30T20:00:00+00:00'
};

function plan(activeStreams: { piped: number; transcodes: number }, recommended: string): BackendPlaybackPlan {
  return {
    asset: {
      id: 'asset-1',
      resourceId: 'course-1',
      lessonId: 'les-1',
      mediaType: 'video',
      fileName: 'lesson-1.mkv',
      fileSize: 456789,
      mimeType: 'video/x-matroska'
    },
    probe: { container: 'matroska,webm', videoCodec: 'h264', audioCodec: 'aac', durationSeconds: 754.2 },
    probeUnavailableReason: null,
    rungs: [
      { via: 'serve', available: true, recommended: recommended === 'serve' },
      { via: 'remux', available: true, recommended: recommended === 'remux' },
      { via: 'transcode', available: true, recommended: recommended === 'transcode' }
    ],
    activeStreams
  };
}

function fakeClient(behavior: 'plan' | 'busy' | 'down'): BackendClient {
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
    getPlaybackPlan:
      behavior === 'down'
        ? () => Promise.reject(new BackendError('Network error', { status: null }))
        : () =>
            Promise.resolve(
              behavior === 'busy'
                ? plan({ piped: 2, transcodes: 1 }, 'transcode')
                : plan({ piped: 0, transcodes: 0 }, 'remux')
            ),
    createPlaybackTicket: (mediaId, via) =>
      Promise.resolve({
        url: `http://127.0.0.1:8000/api/v1/media/${mediaId}/stream?via=${via}&ticket=story-ticket`,
        expiresAt: '2026-12-31T10:35:00+00:00'
      }),
    reportMediaProgress: () => Promise.resolve(),
    uploadToInbox: unused,
    listInbox: unused,
    acceptInboxItem: unused,
    discardInboxItem: unused,
    syncWrites: unused
  } as BackendClient;
}

/** Presses the action and waits until the plan (or the failure) has
 * landed: the rung buttons appearing is the settled state. */
const askForPlan = async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
  const canvas = within(canvasElement);
  await userEvent.click(canvas.getByRole('button'));
  await waitFor(() => expect(canvas.getAllByRole('button').length).toBeGreaterThan(1));
};

const meta: Meta<typeof HostPlayback> = {
  title: 'Componentes/HostPlayback',
  component: HostPlayback,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

/** The host answers with a plan: the MKV's codecs are web-native in
 * a foreign container, so the ladder recommends the remux rung; the
 * asset carries a resume mark from the copy. */
export const PlanConPeldanos: Story = {
  args: { client: fakeClient('plan'), asset: videoAsset, progress: assetProgress },
  play: askForPlan
};

/** The host is at capacity for the recommended rung (both pipes
 * busy, the transcode slot taken): the busy verdict is explained
 * BEFORE playing, and Play stays off for that rung. */
export const AnfitrionOcupado: Story = {
  args: { client: fakeClient('busy'), asset: videoAsset, progress: assetProgress },
  play: askForPlan
};

/** No plan at all: the host does not answer. The action names the
 * failure instead of dying in silence. */
export const SinPlanAnfitrionCaido: Story = {
  args: { client: fakeClient('down'), asset: videoAsset, progress: null },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button'));
    await waitFor(() => expect(canvasElement.querySelector('[data-slot="alert"]')).not.toBeNull());
  }
};
