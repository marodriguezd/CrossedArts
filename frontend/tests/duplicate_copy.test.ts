// Tests for the light duplicate (`src/platform/duplicate.ts`, V4b):
// the device side of the V4a package — parsing, validation, the
// store seam and the refresh order (parse BEFORE save, so a bad
// package never clobbers the copy already on the device). The ZIP
// fixture mirrors the backend's payload shapes field by field
// (backend/app/services/light_duplicate.py).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';

import { createBackendClient } from '../src/platform/backend.ts';
import {
  DuplicatePackageError,
  createMemoryDuplicateStore,
  deleteDuplicateCopy,
  loadDuplicateCopy,
  parseDuplicatePackage,
  refreshDuplicateCopy
} from '../src/platform/duplicate.ts';
import { parseUrlState } from '../src/services/deepLinking.ts';

const GENERATED_AT = '2026-12-31T07:00:00+00:00';
const COVER_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0x01]);
const VTT = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nHola, mundo\n';

function fixturePackage(overrides: { version?: number; format?: string } = {}): Uint8Array {
  const manifest = {
    format: overrides.format ?? 'crossedarts-duplicate',
    version: overrides.version ?? 1,
    generated_at: GENERATED_AT,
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
        title: 'Curso de cocina',
        description: 'Cocina básica',
        cover_path: '/static/covers/cover.jpg',
        cover_entry: 'covers/cover.jpg',
        category: 'cocina',
        status: 'active',
        source_path: '/library/cocina',
        created_at: '2026-12-01T10:00:00+00:00',
        updated_at: '2026-12-20T10:00:00+00:00',
        difficulty: 'beginner'
      },
      {
        id: 'book-1',
        type: 'book',
        title: 'Recetario',
        description: null,
        cover_path: null,
        cover_entry: null,
        category: null,
        status: 'active',
        source_path: '/library/recetario.epub',
        created_at: '2026-12-02T10:00:00+00:00',
        updated_at: '2026-12-21T10:00:00+00:00',
        author: 'Autor Ejemplo',
        reading_percentage: 40
      }
    ],
    modules: [{ id: 'mod-1', course_id: 'course-1', title: 'Módulo 1', order_index: 0 }],
    lessons: [
      {
        id: 'les-1',
        module_id: 'mod-1',
        title: 'Lección 1',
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
        file_path: 'cocina/leccion-1.mp4',
        file_name: 'leccion-1.mp4',
        file_size: 456789,
        mime_type: 'video/mp4',
        created_at: '2026-12-01T10:05:00+00:00'
      },
      {
        id: 'asset-2',
        resource_id: 'book-1',
        lesson_id: null,
        media_type: 'epub',
        file_path: 'recetario.epub',
        file_name: 'recetario.epub',
        file_size: 12345,
        mime_type: 'application/epub+zip',
        created_at: '2026-12-02T10:05:00+00:00'
      }
    ]
  };
  const graph = {
    concepts: [{ id: 'concept-1', name: 'Sofrito', description: null, created_at: null, updated_at: null }],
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
    'covers/cover.jpg': COVER_BYTES,
    'subtitles/asset-1.vtt': strToU8(VTT)
  });
}

function clientReturning(body: BodyInit, status = 200): ReturnType<typeof createBackendClient> {
  const fetchFn = (async () => new Response(body, { status })) as typeof fetch;
  return createBackendClient('http://127.0.0.1:8000', fetchFn);
}

test('duplicate parse: the V4a package opens whole (manifest, catalogue, graph, progress, covers, subtitles)', () => {
  const copy = parseDuplicatePackage(fixturePackage(), { savedAt: 1234, persistent: false });
  assert.equal(copy.manifest.format, 'crossedarts-duplicate');
  assert.equal(copy.manifest.version, 1);
  assert.equal(copy.manifest.generatedAt, GENERATED_AT);
  assert.deepEqual(copy.manifest.counts, {
    resources: 2,
    assets: 2,
    concepts: 1,
    connections: 1,
    progress: 1,
    covers: 1,
    coversMissing: 0,
    subtitles: 1
  });
  assert.equal(copy.resources.length, 2);
  const course = copy.resources.find((r) => r.type === 'course');
  assert.equal(course?.coverEntry, 'covers/cover.jpg');
  assert.equal(course?.difficulty, 'beginner');
  const book = copy.resources.find((r) => r.type === 'book');
  assert.equal(book?.author, 'Autor Ejemplo');
  assert.equal(book?.readingPercentage, 40);
  assert.equal(book?.coverEntry, null);
  assert.equal(copy.lessons[0]?.moduleId, 'mod-1');
  assert.equal(copy.assets[0]?.lessonId, 'les-1');
  assert.equal(copy.assets[1]?.lessonId, null);
  assert.deepEqual(copy.covers.get('covers/cover.jpg'), COVER_BYTES);
  assert.equal(copy.subtitles.get('asset-1'), VTT);
  assert.equal(copy.progress[0]?.mediaAssetId, 'asset-1');
  assert.equal(copy.progress[0]?.isWatched, false);
  assert.equal(copy.byteSize, fixturePackage().length);
  assert.equal(copy.savedAt, 1234);
  assert.equal(copy.persistent, false);
});

test('duplicate parse: garbage, a foreign format and a missing entry are invalid packages', () => {
  assert.throws(
    () => parseDuplicatePackage(new Uint8Array([1, 2, 3])),
    (err: unknown) => err instanceof DuplicatePackageError && err.unsupportedVersion === null
  );
  assert.throws(
    () => parseDuplicatePackage(fixturePackage({ format: 'something-else' })),
    (err: unknown) => err instanceof DuplicatePackageError && err.unsupportedVersion === null
  );
  const noCatalogue = zipSync({
    'manifest.json': strToU8(
      JSON.stringify({ format: 'crossedarts-duplicate', version: 1, generated_at: GENERATED_AT, counts: {} })
    )
  });
  assert.throws(() => parseDuplicatePackage(noCatalogue), DuplicatePackageError);
});

test('duplicate parse: a future package version is unsupported, and says which', () => {
  assert.throws(
    () => parseDuplicatePackage(fixturePackage({ version: 2 })),
    (err: unknown) => err instanceof DuplicatePackageError && err.unsupportedVersion === 2
  );
});

test('duplicate refresh: downloads, parses and only then saves; a bad refresh keeps the previous copy', async () => {
  const store = createMemoryDuplicateStore();
  const pkg = fixturePackage();
  const good = clientReturning(pkg);
  const copy = await refreshDuplicateCopy(good, store);
  assert.equal(copy.manifest.generatedAt, GENERATED_AT);
  const stored = await store.load();
  assert.ok(stored);
  assert.deepEqual(stored.bytes, pkg);

  // A corrupt download must not clobber the copy already on the device.
  const corrupt = clientReturning(new Uint8Array([9, 9, 9]));
  await assert.rejects(() => refreshDuplicateCopy(corrupt, store), DuplicatePackageError);
  const after = await loadDuplicateCopy(store);
  assert.equal(after.error, null);
  assert.equal(after.copy?.manifest.generatedAt, GENERATED_AT);

  // An unsupported version does not clobber it either.
  const future = clientReturning(fixturePackage({ version: 3 }));
  await assert.rejects(
    () => refreshDuplicateCopy(future, store),
    (err: unknown) => err instanceof DuplicatePackageError && err.unsupportedVersion === 3
  );
  const stillThere = await loadDuplicateCopy(store);
  assert.equal(stillThere.copy?.manifest.generatedAt, GENERATED_AT);
});

test('duplicate store: empty loads as no copy, delete clears, an unreadable stored package surfaces as error', async () => {
  const store = createMemoryDuplicateStore();
  assert.deepEqual(await loadDuplicateCopy(store), { copy: null, error: null });

  await refreshDuplicateCopy(clientReturning(fixturePackage()), store);
  await deleteDuplicateCopy(store);
  assert.deepEqual(await loadDuplicateCopy(store), { copy: null, error: null });

  // A stored package that no longer parses is reported, not hidden.
  await store.save({ bytes: new Uint8Array([7, 7]), savedAt: 5 });
  const broken = await loadDuplicateCopy(store);
  assert.equal(broken.copy, null);
  assert.ok(broken.error instanceof DuplicatePackageError);
});

test('duplicate wiring: the duplicate tab is routable and the import view carries the copy block', () => {
  assert.equal(parseUrlState('#tab=duplicate').tab, 'duplicate');
  assert.equal(parseUrlState('?tab=duplicate').tab, 'duplicate');

  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /currentTab === 'duplicate'/);
  assert.match(app, /handleNavigateTab\('duplicate'\)/);

  const importView = readFileSync(new URL('../src/pages/LibraryImport.tsx', import.meta.url), 'utf8');
  assert.match(importView, /<DuplicateSection/);
});
