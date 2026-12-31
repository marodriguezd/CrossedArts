import type { Meta, StoryObj } from '@storybook/react-vite';
import { strToU8, zipSync } from 'fflate';
import { BackendError, type BackendClient } from '../platform/backend.ts';
import { createMemoryDuplicateStore, type DuplicateStore } from '../platform/duplicate.ts';
import { DuplicateSection } from './DuplicateSection.tsx';

/** «Copia ligera» block (V4b): the light duplicate's home inside the
 * import section. No live backend exists in the catalog, so each
 * story injects a fake client (real V4a shapes) and an in-memory
 * copy store — the states below are the real block answering them. */

export function duplicateFixturePackage(): Uint8Array {
  const manifest = {
    format: 'crossedarts-duplicate',
    version: 1,
    generated_at: '2026-12-31T07:00:00+00:00',
    counts: {
      resources: 2,
      assets: 2,
      concepts: 1,
      connections: 1,
      progress: 1,
      covers: 1,
      covers_missing: 0,
      subtitles: 1
    }
  };
  const catalogue = {
    resources: [
      {
        id: 'course-1',
        type: 'course',
        title: 'Cooking course',
        description: 'Basic cooking',
        cover_path: '/static/covers/cover.jpg',
        cover_entry: 'covers/cover.jpg',
        category: 'cooking',
        status: 'active',
        source_path: '/library/cooking',
        created_at: '2026-12-01T10:00:00+00:00',
        updated_at: '2026-12-20T10:00:00+00:00',
        difficulty: 'beginner'
      },
      {
        id: 'book-1',
        type: 'book',
        title: 'Cookbook',
        description: null,
        cover_path: null,
        cover_entry: null,
        category: null,
        status: 'active',
        source_path: '/library/cookbook.epub',
        created_at: '2026-12-02T10:00:00+00:00',
        updated_at: '2026-12-21T10:00:00+00:00',
        author: 'Example Author',
        reading_percentage: 40
      }
    ],
    modules: [{ id: 'mod-1', course_id: 'course-1', title: 'Module 1', order_index: 0 }],
    lessons: [
      {
        id: 'les-1',
        module_id: 'mod-1',
        title: 'Lesson 1',
        description: null,
        duration_minutes: 12,
        is_completed: false,
        lesson_type: 'video',
        order_index: 0
      }
    ],
    tasks: [],
    assets: [
      {
        id: 'asset-1',
        resource_id: 'course-1',
        lesson_id: 'les-1',
        media_type: 'video',
        file_path: 'cooking/lesson-1.mp4',
        file_name: 'lesson-1.mp4',
        file_size: 456789,
        mime_type: 'video/mp4',
        created_at: '2026-12-01T10:05:00+00:00'
      },
      {
        id: 'asset-2',
        resource_id: 'book-1',
        lesson_id: null,
        media_type: 'epub',
        file_path: 'cookbook.epub',
        file_name: 'cookbook.epub',
        file_size: 12345,
        mime_type: 'application/epub+zip',
        created_at: '2026-12-02T10:05:00+00:00'
      }
    ]
  };
  const graph = {
    concepts: [{ id: 'concept-1', name: 'Soffritto', description: null, created_at: null, updated_at: null }],
    connections: [
      {
        id: 'conn-1',
        source_id: 'concept-1',
        source_type: 'concept',
        target_id: 'course-1',
        target_type: 'course',
        connection_type: 'related',
        weight: 0.5,
        created_at: null,
        updated_at: null
      }
    ]
  };
  const progress = [
    {
      media_asset_id: 'asset-1',
      last_position: 30,
      duration: 120,
      is_watched: false,
      updated_at: '2026-12-30T20:00:00+00:00'
    }
  ];
  return zipSync({
    'manifest.json': strToU8(JSON.stringify(manifest)),
    'catalogue.json': strToU8(JSON.stringify(catalogue)),
    'graph.json': strToU8(JSON.stringify(graph)),
    'progress.json': strToU8(JSON.stringify(progress)),
    'covers/cover.jpg': new Uint8Array([0xff, 0xd8, 0xff, 0x01]),
    'subtitles/asset-1.vtt': strToU8('WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nHello, world\n')
  });
}

function fakeClient(behavior: 'ok' | 'down'): BackendClient {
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
    downloadDuplicate:
      behavior === 'ok'
        ? () => Promise.resolve(duplicateFixturePackage())
        : () => Promise.reject(new BackendError('Network error', { status: null })),
    getPlaybackPlan: unused,
    createPlaybackTicket: unused,
    reportMediaProgress: unused,
    uploadToInbox: unused,
    listInbox: unused,
    acceptInboxItem: unused,
    discardInboxItem: unused,
    syncWrites: unused
  } as BackendClient;
}

function storeWithCopy(): DuplicateStore {
  const store = createMemoryDuplicateStore(true);
  void store.save({ bytes: duplicateFixturePackage(), savedAt: new Date('2026-12-31T08:15:00').getTime() });
  return store;
}

function storeWithBrokenCopy(): DuplicateStore {
  const store = createMemoryDuplicateStore(true);
  void store.save({ bytes: new Uint8Array([7, 7, 7]), savedAt: new Date('2026-12-30T22:00:00').getTime() });
  return store;
}

const meta: Meta<typeof DuplicateSection> = {
  title: 'Componentes/DuplicateSection',
  component: DuplicateSection,
  parameters: { layout: 'padded' }
};

export default meta;

type Story = StoryObj<typeof meta>;

/** Linked host, nothing downloaded yet: the invitation and the button. */
export const SinCopia: Story = {
  args: { client: fakeClient('ok'), store: createMemoryDuplicateStore(true), onBrowse: () => {} }
};

/** A copy already lives on this device: its date, size and counts,
 * with update, browse and delete on offer. */
export const ConCopia: Story = {
  args: { client: fakeClient('ok'), store: storeWithCopy(), onBrowse: () => {} }
};

/** The host is unreachable and no copy exists: the block still says
 * what it is; the download button will name the failure when tried. */
export const AnfitrionCaido: Story = {
  args: { client: fakeClient('down'), store: createMemoryDuplicateStore(true), onBrowse: () => {} }
};

/** The stored copy cannot be read: the block says so and offers the
 * way out (delete it and download a fresh one). */
export const CopiaGuardadaIlegible: Story = {
  args: { client: fakeClient('ok'), store: storeWithBrokenCopy(), onBrowse: () => {} }
};
