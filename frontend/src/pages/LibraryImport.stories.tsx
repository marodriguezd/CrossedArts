import React, { useEffect } from 'react';
import type { Decorator, Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../App.tsx';
import { appRoute, demoIdsLoader } from '../stories/harness.ts';

/** LibraryImport screen («Ver la magia», V2b): the real `App` at the
 * import route. The backend is a separate plane the catalog has no
 * server for, so the linked stories stub `window.fetch` for the
 * story backend's origin only (every other request goes to the real
 * fetch) and point the app's own persisted link at it — the states
 * below are the real view answering real-shaped V1/V2a payloads. */

const STORY_BACKEND_BASE = 'http://127.0.0.1:8000';
const BACKEND_URL_KEY = 'crossedarts-backend-url';

interface BackendFixture {
  status: unknown;
  scans: unknown;
}

let activeFixture: BackendFixture | null = null;
let installedOriginal: typeof fetch | null = null;

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

function installBackend(fixture: BackendFixture | null): void {
  try {
    if (fixture) window.localStorage.setItem(BACKEND_URL_KEY, STORY_BACKEND_BASE);
    else window.localStorage.removeItem(BACKEND_URL_KEY);
  } catch {
    // Storage unavailable: the unlinked story still reads as unlinked.
  }
  activeFixture = fixture;
  if (!fixture || installedOriginal) return;
  const original = window.fetch;
  installedOriginal = original;
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (activeFixture && url === `${STORY_BACKEND_BASE}/api/v1/library/status`) {
      return Promise.resolve(jsonResponse(activeFixture.status));
    }
    if (activeFixture && url === `${STORY_BACKEND_BASE}/api/v1/library/scans`) {
      return Promise.resolve(jsonResponse(activeFixture.scans));
    }
    if (activeFixture && url === `${STORY_BACKEND_BASE}/api/v1/library/inbox`) {
      // V6b: the inbox block lists an empty tray in these states; its
      // own states live in the InboxSection catalog.
      return Promise.resolve(jsonResponse([]));
    }
    if (activeFixture && url === `${STORY_BACKEND_BASE}/api/v1/sync/writes`) {
      return Promise.resolve(jsonResponse({ results: [] }));
    }
    return original(input, init);
  };
}

function restoreBackend(): void {
  activeFixture = null;
  if (installedOriginal) {
    window.fetch = installedOriginal;
    installedOriginal = null;
  }
}

const StubScope: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  useEffect(() => restoreBackend, []);
  return <>{children}</>;
};

const withBackend =
  (fixture: BackendFixture | null): Decorator =>
  (Story) => {
    installBackend(fixture);
    return <StubScope>{Story()}</StubScope>;
  };

const meta: Meta<typeof App> = {
  title: 'Pantallas/LibraryImport',
  component: App,
  loaders: [demoIdsLoader],
  decorators: [appRoute('#tab=import')]
};

export default meta;

type Story = StoryObj<typeof meta>;

/** No backend URL saved: the view explains the link and points at Settings. */
export const SinEnlace: Story = {
  decorators: [withBackend(null)]
};

/** Linked, watcher active, with a recent history of passes. */
export const ConPasadas: Story = {
  decorators: [
    withBackend({
      status: {
        library_root: '/home/user/CrossedArts/library',
        watching: true,
        last_scan_at: '2026-12-31T05:41:12+00:00',
        last_scan: {
          discovered: 128,
          created: 2,
          updated: 1,
          errors: [],
          warnings: [],
          origin: 'watcher'
        },
        last_error: null
      },
      scans: [
        {
          scanned_at: '2026-12-31T05:41:12+00:00',
          origin: 'watcher',
          scan: { discovered: 128, created: 2, updated: 1, already_known: 125, errors: [], warnings: [] },
          error: null
        },
        {
          scanned_at: '2026-12-31T05:36:03+00:00',
          origin: 'import',
          scan: { discovered: 3, created: 3, updated: 0, already_known: 0, errors: [], warnings: [] },
          error: null
        },
        {
          scanned_at: '2026-12-31T05:20:44+00:00',
          origin: 'manual',
          scan: { discovered: 125, created: 0, updated: 0, already_known: 125, errors: [], warnings: [] },
          error: null
        }
      ]
    })
  ]
};

/** Linked, with a failed pass and per-file errors in the history. */
export const ConErrores: Story = {
  decorators: [
    withBackend({
      status: {
        library_root: '/home/user/CrossedArts/library',
        watching: true,
        last_scan_at: '2026-12-31T05:41:12+00:00',
        last_scan: {
          discovered: 96,
          created: 0,
          updated: 0,
          errors: ['Cooking course/lesson-04.mp4: could not read the file'],
          warnings: [],
          origin: 'watcher'
        },
        last_error: 'The library pass failed: permission denied on "Cooking course"'
      },
      scans: [
        {
          scanned_at: '2026-12-31T05:41:12+00:00',
          origin: 'watcher',
          scan: null,
          error: 'The library pass failed: permission denied on "Cooking course"'
        },
        {
          scanned_at: '2026-12-31T05:12:30+00:00',
          origin: 'watcher',
          scan: {
            discovered: 96,
            created: 1,
            updated: 0,
            already_known: 95,
            errors: ['Cooking course/lesson-04.mp4: could not read the file'],
            warnings: ['Photography course: folder with no videos or documents']
          },
          error: null
        }
      ]
    })
  ]
};
