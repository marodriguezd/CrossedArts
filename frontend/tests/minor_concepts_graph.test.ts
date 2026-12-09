/**
 * Audit point 12, graph blocks 1 + 2 (minor items).
 *
 * Block 1 — concept-name normalization (trim + casefold):
 *  - `normalizeConceptName` / `conceptNamesEqual` (services/conceptName.ts)
 *  - merge import classifies `react` against a local `React` as the same
 *    concept (not a conflict, not a copy); different content stays a
 *    normal `name-taken` conflict
 *  - `graphDao.getConceptByName` looks a concept up case-insensitively
 *
 * Block 2 — large graphs:
 *  - render cap (`capGraphForRendering`): applied and reported, best
 *    connected nodes kept, edges to hidden nodes dropped
 *  - incremental DataSet diff (`diffDataSetItems`): no node/edge is lost
 *  - adaptive physics (`physicsIterationsFor`): small graphs do not run
 *    the old fixed 150 iterations
 *  - the stats-click focus no longer uses a `setTimeout(..., 80)`
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { dbBridge } from '../src/db/sqliteBridge.ts';
import { dao } from '../src/db/dao.ts';
import { normalizeConceptName, conceptNamesEqual } from '../src/services/conceptName.ts';
import {
  MERGE_TABLE_ORDER,
  planMergeBackup,
  type MergeBackupData
} from '../src/services/mergeImport.ts';
import {
  capGraphForRendering,
  diffDataSetItems,
  physicsIterationsFor,
  DEFAULT_GRAPH_RENDER_LIMIT
} from '../src/services/graphExploration.ts';
import type { ConceptEdge, ConceptNode } from '../src/types/models.ts';
import { en } from '../src/i18n/locales/en.ts';
import { es } from '../src/i18n/locales/es.ts';

/* -------------------------------------------------------------------------- */
/* Block 1 — normalization                                                     */
/* -------------------------------------------------------------------------- */

test('12.g1 normalizeConceptName trims and casefolds', () => {
  assert.equal(normalizeConceptName('  React  '), 'react');
  assert.equal(normalizeConceptName('REACT'), 'react');
  assert.equal(normalizeConceptName('ReAcT'), 'react');
  assert.equal(normalizeConceptName(''), '');
  assert.equal(normalizeConceptName('   '), '');
  assert.equal(normalizeConceptName(null), '');
  assert.equal(normalizeConceptName(undefined), '');
  assert.equal(normalizeConceptName(42), '');
});

test('12.g1 normalization keeps accents (no diacritic stripping)', () => {
  // 'Árbol' folds to 'árbol', so it matches 'árbol' ...
  assert.equal(normalizeConceptName('Árbol'), 'árbol');
  assert.ok(conceptNamesEqual('Árbol', 'árbol'));
  // ... but NOT 'arbol': stripping accents would conflate distinct words
  // ('papá' / 'papa'), so it is deliberately out of scope.
  assert.ok(!conceptNamesEqual('Árbol', 'arbol'));
  assert.ok(!conceptNamesEqual('papá', 'papa'));
});

test('12.g1 conceptNamesEqual ignores case and surrounding spaces only', () => {
  assert.ok(conceptNamesEqual('React', '  react '));
  assert.ok(!conceptNamesEqual('React', 'Vue'));
  assert.ok(!conceptNamesEqual('', ''));
  assert.ok(!conceptNamesEqual('   ', 'react'));
});

function emptyDump(): MergeBackupData {
  const dump: MergeBackupData = {};
  for (const table of MERGE_TABLE_ORDER) dump[table] = [];
  return dump;
}

function localWithConcept(name: string, description: string): MergeBackupData {
  const dump = emptyDump();
  dump.concept = [{ id: 'con-1', name, description }];
  return dump;
}

test('12.g1 merge: incoming concept differing only in case/spaces is identical', () => {
  const local = localWithConcept('React', 'Biblioteca de UI');
  for (const incomingName of ['react', 'REACT', '  React  ', '  rEaCt ']) {
    const incoming = emptyDump();
    incoming.concept = [{ id: 'con-2', name: incomingName, description: 'Biblioteca de UI' }];
    const plan = planMergeBackup(incoming, local);
    const entry = plan.tables.find((item) => item.table === 'concept')!;
    assert.deepEqual(entry.identical, ['con-2'], `name ${JSON.stringify(incomingName)}`);
    assert.equal(entry.conflicts.length, 0, `name ${JSON.stringify(incomingName)}`);
    assert.equal(entry.toCreate.length, 0, `name ${JSON.stringify(incomingName)}`);
    assert.equal(plan.totalCopies, 0);
  }
});

test('12.g1 merge: same normalized name with different content is a normal conflict', () => {
  const local = localWithConcept('React', 'Biblioteca de UI');
  const incoming = emptyDump();
  incoming.concept = [{ id: 'con-2', name: 'react', description: 'Otra descripción' }];
  const plan = planMergeBackup(incoming, local);
  const entry = plan.tables.find((item) => item.table === 'concept')!;
  assert.equal(entry.conflicts.length, 1);
  assert.equal(entry.conflicts[0].reason, 'name-taken');
  assert.equal(entry.identical.length, 0);
  assert.equal(entry.copies.length, 0);
});

test('12.g1 merge: same id, name differing only in case, is identical too', () => {
  const local = localWithConcept('React', 'Biblioteca de UI');
  const incoming = emptyDump();
  incoming.concept = [{ id: 'con-1', name: 'REACT', description: 'Biblioteca de UI' }];
  const plan = planMergeBackup(incoming, local);
  const entry = plan.tables.find((item) => item.table === 'concept')!;
  assert.deepEqual(entry.identical, ['con-1']);
  assert.equal(entry.conflicts.length, 0);
});

test('12.g1 getConceptByName is case- and whitespace-insensitive', async () => {
  await dbBridge.init();
  // Seeded concept: ('cp1', 'React 18', ...).
  const exact = await dao.getConceptByName('React 18');
  assert.equal(exact?.id, 'cp1');
  const folded = await dao.getConceptByName('  rEaCt 18 ');
  assert.equal(folded?.id, 'cp1');
  assert.equal(folded?.name, 'React 18');
  assert.equal(await dao.getConceptByName('no existe'), null);
  assert.equal(await dao.getConceptByName(''), null);
  assert.equal(await dao.getConceptByName('   '), null);
});

/* -------------------------------------------------------------------------- */
/* Block 2 — large graphs                                                      */
/* -------------------------------------------------------------------------- */

function graphFixture(): { nodes: ConceptNode[]; edges: ConceptEdge[] } {
  const nodes: ConceptNode[] = ['n0', 'n1', 'n2', 'n3', 'n4'].map((id) => ({
    id,
    name: `Nodo ${id}`,
    node_type: 'concept' as const
  }));
  const edges: ConceptEdge[] = [
    { id: 'e1', source_id: 'n0', target_id: 'n1', connection_type: 'related_to', weight: 1 },
    { id: 'e2', source_id: 'n0', target_id: 'n2', connection_type: 'related_to', weight: 1 },
    { id: 'e3', source_id: 'n0', target_id: 'n3', connection_type: 'related_to', weight: 1 },
    { id: 'e4', source_id: 'n1', target_id: 'n2', connection_type: 'related_to', weight: 1 }
  ];
  return { nodes, edges };
}

test('12.g2 render cap is not applied below the limit', () => {
  const { nodes, edges } = graphFixture();
  const capped = capGraphForRendering(nodes, edges);
  assert.equal(capped.capped, false);
  assert.equal(capped.totalNodes, 5);
  assert.equal(capped.renderedNodes, 5);
  assert.equal(capped.hiddenNodeCount, 0);
  assert.deepEqual(capped.nodes.map((node) => node.id), ['n0', 'n1', 'n2', 'n3', 'n4']);
  assert.equal(capped.edges.length, 4);
});

test('12.g2 render cap keeps the best-connected nodes and drops dangling edges', () => {
  const { nodes, edges } = graphFixture();
  // Degrees: n0=3, n1=2, n2=2, n3=1, n4=0. Limit 3 keeps n0, n1, n2.
  const capped = capGraphForRendering(nodes, edges, 3);
  assert.equal(capped.capped, true);
  assert.equal(capped.totalNodes, 5);
  assert.equal(capped.renderedNodes, 3);
  assert.equal(capped.hiddenNodeCount, 2);
  assert.deepEqual(capped.nodes.map((node) => node.id), ['n0', 'n1', 'n2']);
  // e3 touches hidden n3 and is dropped; the other three survive.
  assert.deepEqual(capped.edges.map((edge) => edge.id), ['e1', 'e2', 'e4']);
});

test('12.g2 render cap default is a real bound (300)', () => {
  assert.ok(DEFAULT_GRAPH_RENDER_LIMIT > 0);
  const nodes: ConceptNode[] = Array.from({ length: 301 }, (_, i) => ({
    id: `n${i}`,
    name: `Nodo ${i}`,
    node_type: 'concept' as const
  }));
  const capped = capGraphForRendering(nodes, []);
  assert.equal(capped.capped, true);
  assert.equal(capped.renderedNodes, DEFAULT_GRAPH_RENDER_LIMIT);
  assert.equal(capped.hiddenNodeCount, 1);
});

test('12.g2 the cap notice key exists in every locale with both placeholders', () => {
  for (const [code, table] of [['en', en], ['es', es]] as const) {
    const value = (table as Record<string, string>)['graph.renderCap'];
    assert.ok(value && value.length > 0, `${code}: graph.renderCap missing`);
    assert.ok(value.includes('{a}') && value.includes('{b}'), `${code}: placeholders`);
    assert.notEqual(value, 'graph.renderCap');
  }
});

test('12.g2 incremental DataSet diff loses no node or edge', () => {
  const prev = [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'B' }
  ];
  const next = [
    { id: 'a', label: 'A2' },
    { id: 'c', label: 'C' }
  ];
  const diff = diffDataSetItems(prev, next);
  assert.deepEqual(diff.added, [{ id: 'c', label: 'C' }]);
  assert.deepEqual(diff.updated, [{ id: 'a', label: 'A2' }]);
  assert.deepEqual(diff.removedIds, ['b']);

  // Applying the diff to the previous snapshot yields exactly the next one.
  const byId = new Map(prev.map((item) => [item.id, { ...item }]));
  for (const id of diff.removedIds) byId.delete(String(id));
  for (const item of diff.updated) byId.set(String(item.id), { ...item });
  for (const item of diff.added) byId.set(String(item.id), { ...item });
  assert.deepEqual(
    Array.from(byId.values()).sort((x, y) => x.id.localeCompare(y.id)),
    next
  );
});

test('12.g2 incremental diff is a no-op for an unchanged snapshot', () => {
  const items = [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'B' }
  ];
  assert.deepEqual(diffDataSetItems(items, items.map((item) => ({ ...item }))), {
    added: [],
    updated: [],
    removedIds: []
  });
});

test('12.g2 physics is adaptive: small graphs do not run 150 fixed iterations', () => {
  assert.equal(physicsIterationsFor(0), 50);
  assert.equal(physicsIterationsFor(5), 50);
  assert.equal(physicsIterationsFor(25), 50);
  assert.equal(physicsIterationsFor(26), 100);
  assert.equal(physicsIterationsFor(100), 100);
  assert.equal(physicsIterationsFor(101), 150);
  assert.equal(physicsIterationsFor(1000), 150);
  // Monotonic and bounded by the historic value.
  let previous = 0;
  for (const n of [1, 10, 25, 26, 50, 100, 101, 300, 10000]) {
    const iterations = physicsIterationsFor(n);
    assert.ok(iterations >= previous, `not monotonic at ${n}`);
    assert.ok(iterations <= 150, `exceeds historic 150 at ${n}`);
    previous = iterations;
  }
});

test('12.g2 stats-click focus no longer uses a setTimeout', () => {
  const src = readFileSync(
    fileURLToPath(new URL('../src/pages/KnowledgeGraph.tsx', import.meta.url)),
    'utf8'
  );
  assert.ok(!src.includes('setTimeout('), 'KnowledgeGraph still calls setTimeout');
  assert.ok(src.includes('pendingFocusRef'), 'no deterministic pending-focus ref');
  assert.ok(src.includes('capGraphForRendering'), 'render cap not wired in the page');
  assert.ok(src.includes('diffDataSetItems'), 'incremental DataSet update not wired in the page');
  assert.ok(src.includes('physicsIterationsFor'), 'adaptive physics not wired in the page');
  assert.ok(src.includes("tr('graph.renderCap'"), 'cap notice not rendered');
});
