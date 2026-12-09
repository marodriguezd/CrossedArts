import test from 'node:test';
import assert from 'node:assert';
import {
  localMediaService,
  type DiscoveredMediaFile,
  type MatchCandidate,
  type MediaScanReport
} from '../src/services/localMediaService.ts';
import {
  assessMediaRelink,
  collectLessonCandidates,
  describeMediaRelink,
  type MediaRelinkOutcome,
  type MediaRelinkSource
} from '../src/services/mediaRelink.ts';

const dummyHandle = {} as FileSystemFileHandle;

function discovered(name: string, relativePath: string): DiscoveredMediaFile {
  return { name, relativePath, fileHandle: dummyHandle };
}

/**
 * Simulates a folder mounted before the restore: the File System Access
 * picker is unavailable in Node, so the discovered files and the directory
 * handle are injected directly (TS `private` is erased at runtime).
 * Every test that touches the singleton resets it first.
 */
function mountTestFolder(files: DiscoveredMediaFile[]): void {
  const service = localMediaService as any;
  service.activeDirectoryHandle = { name: 'media' };
  service.discoveredFiles = files;
  service.lessonFileMap = new Map();
  service.individualFileMap = new Map();
  service.activeObjectUrls = new Map();
}

function unmountTestFolder(): void {
  const service = localMediaService as any;
  service.activeDirectoryHandle = null;
  service.discoveredFiles = [];
  service.lessonFileMap = new Map();
  service.individualFileMap = new Map();
  service.activeObjectUrls = new Map();
}

function stubSource(
  folder: boolean,
  relinked: { report: MediaScanReport; unlinkedLessons: MatchCandidate[] } | null
): MediaRelinkSource {
  return {
    hasActiveFolder: () => folder,
    relinkLessons: () => relinked
  };
}

test('5.1 Relink: collectLessonCandidates flattens the course hierarchy', () => {
  const candidates = collectLessonCandidates([
    {
      modules: [
        {
          lessons: [
            { id: 'l1', title: 'Intro', media_url: 'intro.mp4' },
            { id: 'l2', title: 'Sin vídeo' }
          ]
        },
        { lessons: [{ id: '', title: 'Sin id', media_url: 'noid.mp4' }] },
        {}
      ]
    },
    { modules: [] },
    {}
  ]);
  assert.deepEqual(candidates, [
    { id: 'l1', title: 'Intro', media_url: 'intro.mp4' },
    { id: 'l2', title: 'Sin vídeo', media_url: undefined }
  ]);
});

test('5.2 Relink: no lesson with recorded media means nothing to relink', () => {
  const lessons: MatchCandidate[] = [
    { id: 'l1', title: 'Apuntes' },
    { id: 'l2', title: 'Texto', media_url: '   ' }
  ];
  const outcome = assessMediaRelink(lessons, stubSource(true, null));
  assert.strictEqual(outcome.status, 'nothing-to-relink');
  assert.strictEqual(describeMediaRelink(outcome, 'es'), null);
});

test('5.3 Relink: without a mounted folder the outcome guides the user to link one', () => {
  const lessons: MatchCandidate[] = [
    { id: 'l1', title: 'Intro', media_url: 'intro.mp4' },
    { id: 'l2', title: 'Avanzado', media_url: 'avanzado.mp4' },
    { id: 'l3', title: 'Sin vídeo' }
  ];
  const outcome = assessMediaRelink(lessons, stubSource(false, null));
  assert.deepEqual(outcome, { status: 'no-folder', lessonsWithMedia: 2 });
  const notice = describeMediaRelink(outcome, 'es');
  assert.ok(notice);
  assert.strictEqual(notice?.tone, 'warning');
  assert.ok(notice?.text.includes('2 lecciones con vídeo'));
  assert.ok(notice?.text.includes('Vincula la carpeta'));
  const english = describeMediaRelink(outcome, 'en');
  assert.ok(english?.text.includes('No media folder is linked'));
});

test('5.4 Relink: a mounted but empty folder is reported as such, not as missing', () => {
  const lessons: MatchCandidate[] = [{ id: 'l1', title: 'Intro', media_url: 'intro.mp4' }];
  const outcome = assessMediaRelink(lessons, stubSource(true, null));
  assert.deepEqual(outcome, { status: 'empty-folder', lessonsWithMedia: 1 });
  const notice = describeMediaRelink(outcome, 'es');
  assert.strictEqual(notice?.tone, 'warning');
  assert.ok(notice?.text.includes('no contiene archivos multimedia'));
});

test('5.5 Relink: after a restore, lessons with a matching file are linked again', () => {
  mountTestFolder([
    discovered('01-virtual-dom-fiber.mp4', '01-virtual-dom-fiber.mp4'),
    discovered('02-usetransition.mp4', '02-usetransition.mp4')
  ]);
  try {
    // The restore replaced the lesson ids, but the files on disk are the
    // same: matching by recorded media_url must re-link the new rows.
    const restored: MatchCandidate[] = [
      { id: 'new-l1', title: '01. Introducción', media_url: '01-virtual-dom-fiber.mp4' },
      { id: 'new-l2', title: '02. useTransition', media_url: '02-usetransition.mp4' }
    ];
    const outcome = assessMediaRelink(restored);
    assert.strictEqual(outcome.status, 'relinked');
    if (outcome.status === 'relinked') {
      assert.strictEqual(outcome.linkedCount, 2);
      assert.strictEqual(outcome.totalWithMedia, 2);
      assert.deepEqual(outcome.unlinkedLessons, []);
    }
    assert.strictEqual(localMediaService.hasLinkedFile('new-l1'), true);
    assert.strictEqual(localMediaService.hasLinkedFile('new-l2'), true);
    const notice = describeMediaRelink(outcome, 'es');
    assert.strictEqual(notice?.tone, 'success');
    assert.ok(notice?.text.includes('2 de 2'));
  } finally {
    unmountTestFolder();
  }
});

test('5.6 Relink: a lesson whose file is gone is reported by name', () => {
  mountTestFolder([discovered('01-virtual-dom-fiber.mp4', '01-virtual-dom-fiber.mp4')]);
  try {
    const restored: MatchCandidate[] = [
      { id: 'new-l1', title: '01. Introducción', media_url: '01-virtual-dom-fiber.mp4' },
      { id: 'new-l2', title: '02. useTransition', media_url: '02-usetransition.mp4' },
      { id: 'new-l3', title: '03. Server Components', media_url: '03-server-components.mp4' },
      { id: 'new-l4', title: '04. Sin archivo', media_url: '04-sin-archivo.mp4' },
      { id: 'new-l5', title: '05. Tampoco', media_url: '05-tampoco.mp4' }
    ];
    const outcome = assessMediaRelink(restored);
    assert.strictEqual(outcome.status, 'relinked');
    if (outcome.status === 'relinked') {
      assert.strictEqual(outcome.linkedCount, 1);
      assert.strictEqual(outcome.totalWithMedia, 5);
      assert.deepEqual(
        outcome.unlinkedLessons.map(l => l.id),
        ['new-l2', 'new-l3', 'new-l4', 'new-l5']
      );
    }
    const notice = describeMediaRelink(outcome, 'es');
    assert.strictEqual(notice?.tone, 'warning');
    // Only the first three titles are named; the rest are counted.
    assert.ok(notice?.text.includes('4 lecciones quedaron sin vídeo'));
    assert.ok(notice?.text.includes('02. useTransition'));
    assert.ok(notice?.text.includes('03. Server Components'));
    assert.ok(notice?.text.includes('04. Sin archivo'));
    assert.ok(notice?.text.includes(' y 1 más'));
    assert.ok(!notice?.text.includes('05. Tampoco'));
  } finally {
    unmountTestFolder();
  }
});

test('5.7 Relink: a title-only match does not count as a relinked video', () => {
  mountTestFolder([discovered('03-server-components-vs-client.mp4', '03-server-components-vs-client.mp4')]);
  try {
    const restored: MatchCandidate[] = [
      // No recorded media_url, but the title stem matches the file.
      { id: 'new-l3', title: '03. Server Components vs Client' }
    ];
    const outcome = assessMediaRelink(restored);
    // Nothing had a recorded video, so there is nothing to report — but the
    // file must still be linked for playback.
    assert.strictEqual(outcome.status, 'nothing-to-relink');
    assert.strictEqual(localMediaService.hasLinkedFile('new-l3'), true);
  } finally {
    unmountTestFolder();
  }
});

test('5.8 Relink: an ambiguous match leaves the lesson unlinked, never guessed', () => {
  mountTestFolder([
    discovered('intro.mp4', 'm1/intro.mp4'),
    discovered('intro.mp4', 'm2/intro.mp4')
  ]);
  try {
    const restored: MatchCandidate[] = [{ id: 'new-l1', title: 'Intro', media_url: 'intro.mp4' }];
    const outcome = assessMediaRelink(restored);
    assert.strictEqual(outcome.status, 'relinked');
    if (outcome.status === 'relinked') {
      assert.strictEqual(outcome.linkedCount, 0);
      assert.deepEqual(outcome.unlinkedLessons.map(l => l.id), ['new-l1']);
    }
    assert.strictEqual(localMediaService.hasLinkedFile('new-l1'), false);
  } finally {
    unmountTestFolder();
  }
});

test('5.9 Relink: relinkLessons replaces the pre-restore mapping instead of merging it', () => {
  mountTestFolder([discovered('01-virtual-dom-fiber.mp4', '01-virtual-dom-fiber.mp4')]);
  try {
    const before: MatchCandidate[] = [{ id: 'old-l1', title: 'Intro', media_url: '01-virtual-dom-fiber.mp4' }];
    assert.ok(localMediaService.relinkLessons(before));
    assert.strictEqual(localMediaService.hasLinkedFile('old-l1'), true);

    const after: MatchCandidate[] = [{ id: 'new-l1', title: 'Intro', media_url: '01-virtual-dom-fiber.mp4' }];
    const relinked = localMediaService.relinkLessons(after);
    assert.ok(relinked);
    assert.strictEqual(relinked?.report.matchedCount, 1);
    assert.strictEqual(localMediaService.hasLinkedFile('new-l1'), true);
    assert.strictEqual(localMediaService.hasLinkedFile('old-l1'), false);
    assert.deepEqual(relinked?.unlinkedLessons, []);
  } finally {
    unmountTestFolder();
  }
});

test('5.10 Relink: relinkLessons returns null without a mounted folder', () => {
  unmountTestFolder();
  const lessons: MatchCandidate[] = [{ id: 'l1', title: 'Intro', media_url: 'intro.mp4' }];
  assert.strictEqual(localMediaService.relinkLessons(lessons), null);
  assert.strictEqual(localMediaService.hasLinkedFile('l1'), false);
});

test('5.11 Relink: notice texts resolve in every language', () => {
  const outcome: MediaRelinkOutcome = {
    status: 'relinked',
    linkedCount: 1,
    totalWithMedia: 3,
    unlinkedLessons: [
      { id: 'l2', title: 'Lección 2', media_url: 'l2.mp4' },
      { id: 'l3', title: 'Lección 3', media_url: 'l3.mp4' }
    ]
  };
  for (const lang of ['es', 'en', 'de', 'fr', 'it', 'zh'] as const) {
    const notice = describeMediaRelink(outcome, lang);
    assert.ok(notice, lang);
    assert.strictEqual(notice?.tone, 'warning');
    assert.ok(notice?.text.includes('2'), lang);
    assert.ok(!notice?.text.includes('{count}'), lang);
    assert.ok(!notice?.text.includes('{titles}'), lang);
  }
  const noFolder: MediaRelinkOutcome = { status: 'no-folder', lessonsWithMedia: 1 };
  assert.ok(describeMediaRelink(noFolder, 'de')?.text.includes('1'));
});
