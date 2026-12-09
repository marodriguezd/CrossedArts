import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { dao } from '../src/db/dao.ts';
import { fetchStudyMinutesByGoal, useGoalProgress } from '../src/hooks/useGoalProgress.ts';
import {
  computeGoalProgress,
  summarizeGoals,
  type GoalProgressContext
} from '../src/services/goals.ts';
import type { LearningGoal } from '../src/types/models.ts';

function goal(overrides: Partial<LearningGoal> & { id: string }): LearningGoal {
  return {
    title: 'Meta de prueba',
    kind: 'custom',
    status: 'active',
    ...overrides
  };
}

function context(overrides: Partial<GoalProgressContext> = {}): GoalProgressContext {
  return {
    courses: new Map(),
    books: new Map(),
    practice: [],
    studyMinutesByGoal: new Map(),
    ...overrides
  };
}

const STUDY_BASIS = 'Minutos de estudio registrados desde que creaste la meta.';

/* ------------------------- F3: fallo del DAO, sin 0 % ------------------------ */

test('minor F3: una medida de tiempo desconocida (DAO fallido) es no medible, no 0 %', () => {
  const progress = computeGoalProgress(
    goal({ id: 'g1', kind: 'study_time', target_value: 300 }),
    context({ studyMinutesByGoal: new Map([['g1', null]]) })
  );
  assert.strictEqual(progress.measurable, false, 'sin medida no hay porcentaje que mostrar');
  assert.strictEqual(progress.percent, null);
  assert.strictEqual(progress.current, null);
  assert.strictEqual(progress.reachedTarget, false);
  // Reutiliza el estado "no medible" que GoalsView ya renderiza (basis, sin %).
  assert.strictEqual(progress.basis, STUDY_BASIS);
});

test('minor F3: un cero medido de verdad sigue siendo 0 % (no se confunde con desconocido)', () => {
  const progress = computeGoalProgress(
    goal({ id: 'g1', kind: 'study_time', target_value: 300 }),
    context({ studyMinutesByGoal: new Map([['g1', 0]]) })
  );
  assert.strictEqual(progress.measurable, true);
  assert.strictEqual(progress.current, 0);
  assert.strictEqual(progress.percent, 0);
});

test('minor F3: minutos medidos siguen derivando el progreso (120 de 300 = 40 %)', () => {
  const progress = computeGoalProgress(
    goal({ id: 'g1', kind: 'study_time', target_value: 300 }),
    context({ studyMinutesByGoal: new Map([['g1', 120]]) })
  );
  assert.strictEqual(progress.measurable, true);
  assert.strictEqual(progress.current, 120);
  assert.strictEqual(progress.percent, 40);
});

test('minor F3: sin entrada en el mapa se mantiene el 0 % histórico (llamantes sin consulta DAO)', () => {
  // Contrato heredado que goals.test.ts fija: un llamante que construye el
  // contexto sin consultar el DAO ve 0. El hook siempre escribe una entrada
  // por meta de tiempo (número o null), así que en producción la ausencia
  // nunca representa un fallo del DAO.
  const progress = computeGoalProgress(
    goal({ id: 'g1', kind: 'study_time', target_value: 100 }),
    context()
  );
  assert.strictEqual(progress.measurable, true);
  assert.strictEqual(progress.current, 0);
  assert.strictEqual(progress.percent, 0);
});

test('minor F3: una meta desconocida nunca cuenta como lista para cerrar', () => {
  const goals = [goal({ id: 'g1', kind: 'study_time', target_value: 60 })];
  const ctx = context({ studyMinutesByGoal: new Map([['g1', null]]) });
  const summary = summarizeGoals(goals, g => computeGoalProgress(g, ctx), '2026-12-09');
  assert.strictEqual(summary.readyToComplete, 0);
});

test('minor F3: el fallo de una meta no tumba ni inventa las demás (una por una)', async () => {
  const original = dao.getStudyMinutesSince;
  const queried: Array<string | undefined> = [];
  dao.getStudyMinutesSince = async (sinceIso?: string) => {
    queried.push(sinceIso);
    if (sinceIso === '2026-01-02') throw new Error('DAO caído');
    return 45;
  };
  try {
    const minutes = await fetchStudyMinutesByGoal([
      goal({ id: 'g-ok', kind: 'study_time', target_value: 60, created_at: '2026-01-01' }),
      goal({ id: 'g-ko', kind: 'study_time', target_value: 60, created_at: '2026-01-02' }),
      goal({ id: 'g-curso', kind: 'course', resource_id: 'c1' })
    ]);
    assert.strictEqual(minutes.get('g-ok'), 45, 'la meta sana conserva sus minutos reales');
    assert.strictEqual(minutes.get('g-ko'), null, 'la meta fallida queda desconocida, no 0');
    assert.strictEqual(minutes.has('g-curso'), false, 'solo las metas de tiempo consultan el DAO');
    assert.deepStrictEqual(queried, ['2026-01-01', '2026-01-02']);
  } finally {
    dao.getStudyMinutesSince = original;
  }
});

test('minor F3: si fallan todas las consultas, todas quedan desconocidas', async () => {
  const original = dao.getStudyMinutesSince;
  dao.getStudyMinutesSince = async () => {
    throw new Error('DAO caído');
  };
  try {
    const minutes = await fetchStudyMinutesByGoal([
      goal({ id: 'g1', kind: 'study_time', target_value: 60, created_at: '2026-01-01' }),
      goal({ id: 'g2', kind: 'study_time', target_value: 90, created_at: '2026-01-01' })
    ]);
    assert.strictEqual(minutes.get('g1'), null);
    assert.strictEqual(minutes.get('g2'), null);
  } finally {
    dao.getStudyMinutesSince = original;
  }
});

test('minor F3: sin metas de tiempo no se consulta el DAO', async () => {
  const original = dao.getStudyMinutesSince;
  let calls = 0;
  dao.getStudyMinutesSince = async () => {
    calls += 1;
    return 0;
  };
  try {
    const minutes = await fetchStudyMinutesByGoal([
      goal({ id: 'g1', kind: 'course', resource_id: 'c1' })
    ]);
    assert.strictEqual(minutes.size, 0);
    assert.strictEqual(calls, 0);
  } finally {
    dao.getStudyMinutesSince = original;
  }
});

/* ------------- F3: primer pintado y señal de refresco (sin DOM) ------------- */

function Probe({ goals, refreshSignal }: { goals: LearningGoal[]; refreshSignal?: unknown }) {
  const progress = useGoalProgress(goals, [], [], [], 'es', refreshSignal);
  const lines = goals.map(g => {
    const p = progress.get(g.id);
    return p?.measurable ? `${g.id}:${p.percent}%` : `${g.id}:no-medible:${p?.basis ?? ''}`;
  });
  return createElement('div', null, lines.join(' | '));
}

test('minor F3: antes de la primera medida la meta de tiempo es no medible, no 0 %', () => {
  // renderToStaticMarkup no ejecuta efectos, así que esto fija exactamente el
  // estado inicial del hook: null (desconocido) hasta que el DAO responda.
  const html = renderToStaticMarkup(
    createElement(Probe, {
      goals: [goal({ id: 'g1', kind: 'study_time', target_value: 300 })]
    })
  );
  assert.match(html, /g1:no-medible/);
  assert.match(html, new RegExp(STUDY_BASIS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(html, /0%/);
});

test('minor F3: el hook acepta la señal de refresco global sin cambiar el primer pintado', () => {
  const html = renderToStaticMarkup(
    createElement(Probe, {
      goals: [goal({ id: 'g1', kind: 'study_time', target_value: 300 })],
      refreshSignal: 7
    })
  );
  assert.match(html, /g1:no-medible/);
  assert.doesNotMatch(html, /0%/);
});

test('minor F3: las metas que no dependen del DAO se miden en el primer pintado', () => {
  const html = renderToStaticMarkup(
    createElement(Probe, {
      goals: [goal({ id: 'g1', kind: 'custom' })]
    })
  );
  assert.match(html, /g1:no-medible:Meta sin medida automática/);
});
