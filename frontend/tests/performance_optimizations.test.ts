import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ensureLocaleLoaded,
  getLoadedLocale,
  getLocaleVersion,
  isLocaleLoaded,
  subscribeLocaleLoaded
} from '../src/i18n/localeLoader.browser.ts';
import { MemoryVectorIndex } from '../src/lib/localEmbeddings/vectorIndex.ts';
import { dbBridge } from '../src/db/sqliteBridge.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(__dirname, '../src');

test('OPT-1: localeLoader.browser keeps non-English locales lazy and loads Spanish dynamically', async () => {
  const source = fs.readFileSync(path.join(SRC_DIR, 'i18n/localeLoader.browser.ts'), 'utf8');
  assert.equal(
    /^import\s+[^;]*['"]\.\/locales\/(?:es|de|fr|it|zh)\.ts['"]/m.test(source),
    false,
    'localeLoader.browser.ts must not statically import non-English locale dictionaries'
  );

  assert.equal(isLocaleLoaded('en'), true);
  assert.ok(getLoadedLocale('en')?.['shell.skipLink']);

  const vBefore = getLocaleVersion();
  const wasLoaded = isLocaleLoaded('es');
  let listenerCalls = 0;
  const unsub = subscribeLocaleLoaded(() => {
    listenerCalls += 1;
  });

  try {
    await Promise.all([ensureLocaleLoaded('es'), ensureLocaleLoaded('es')]);
  } finally {
    unsub();
  }

  assert.equal(isLocaleLoaded('es'), true);
  assert.equal(getLoadedLocale('es')?.['shell.skipLink'], 'Saltar al contenido principal');
  if (!wasLoaded) {
    assert.equal(getLocaleVersion(), vBefore + 1);
    assert.equal(listenerCalls, 1);
  }
});

test('OPT-2: MemoryVectorIndex Float32Array slab handles growth, overwrite, swap-with-last delete, and accuracy', () => {
  const index = new MemoryVectorIndex(4, 2);
  const items = Array.from({ length: 12 }, (_, idx) => ({
    id: `v${idx}`,
    vector: [idx === 0 ? 1 : 0.1 * idx, 1, 0.25 * idx, 0.5],
    metadata: { group: idx % 2 === 0 ? 'even' : 'odd' }
  }));
  index.upsertBatch(items);
  assert.equal(index.size(), 12);

  // Overwrite existing item without growing size
  index.upsert({
    id: 'v5',
    vector: [1, 0, 0, 0],
    metadata: { group: 'special' }
  });
  assert.equal(index.size(), 12);

  // Delete middle slot so swap-with-last moves v11 into v1's slot
  index.delete('v1');
  assert.equal(index.size(), 11);

  const query = [0.7, 0.2, 0.5, 0.3];
  const matches = index.search(query, { limit: 20, minSimilarity: -1 });
  assert.equal(matches.length, 11);
  assert.equal(matches.some((m) => m.id === 'v1'), false);

  const lastItemMatch = matches.find((m) => m.id === 'v11');
  assert.ok(lastItemMatch, 'Swapped last element v11 must stay searchable after delete');

  const v11 = items[11].vector;
  const dot = query.reduce((acc, qv, i) => acc + qv * v11[i], 0);
  const normQ = Math.sqrt(query.reduce((acc, qv) => acc + qv * qv, 0));
  const normV = Math.sqrt(v11.reduce((acc, vv) => acc + vv * vv, 0));
  const expectedCos = dot / (normQ * normV);
  assert.ok(Math.abs(lastItemMatch!.score - expectedCos) < 1e-5);

  const filtered = index.search([1, 0, 0, 0], {
    limit: 5,
    minSimilarity: 0.9,
    filter: (meta) => meta?.group === 'special'
  });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 'v5');
  assert.ok(filtered[0].score > 0.999);

  assert.throws(() => index.upsert({ id: 'bad', vector: [1, 2, 3] }), /Dimensión/);
  assert.throws(() => index.search([1, 2, 3]), /Dimensión/);
});

test('OPT-3: schema creates all 13 performance indexes on initialization', async () => {
  const db = await dbBridge.init();

  const expectedIndexes = [
    'idx_learning_resource_type_status',
    'idx_learning_resource_created',
    'idx_module_course_order',
    'idx_lesson_module_order',
    'idx_note_resource',
    'idx_note_lesson',
    'idx_note_updated',
    'idx_flashcard_resource',
    'idx_flashcard_due',
    'idx_learning_session_status_started',
    'idx_learning_session_resource',
    'idx_learning_session_lesson',
    'idx_practice_work_concept'
  ];

  const idxRes = db.exec("SELECT name FROM sqlite_master WHERE type = 'index'");
  const existingIndexes = new Set((idxRes[0]?.values || []).map((row: any[]) => String(row[0])));
  for (const idxName of expectedIndexes) {
    assert.ok(existingIndexes.has(idxName), `Missing expected performance index: ${idxName}`);
  }
});
