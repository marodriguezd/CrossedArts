/**
 * Punto 3 de la auditoría (F1+F2): las métricas de estudio solo cuentan
 * sesiones completadas con `ended_at`.
 *
 * Criterio canónico: una sesión cuenta como estudio si y solo si
 * `status = 'completed' AND ended_at IS NOT NULL`. Una cancelada conserva
 * su `duration_minutes` como historia pero no es estudio; una activa no es
 * estudio todavía; una completada sin `ended_at` es un resto legado y no
 * cuenta hasta que el backfill reconstruye su `ended_at`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { dbBridge } from '../src/db/sqliteBridge.ts';
import { dao } from '../src/db/dao.ts';
import {
  generateJsonBackup,
  importJsonBackup,
  importJsonBackupMerge
} from '../src/db/exportImport.ts';

const SESSION_COLUMNS =
  'id, resource_id, lesson_id, scope, started_at, ended_at, duration_minutes, inactive_seconds, mode, cards_reviewed, questions_answered, correct_answers, status';

async function backupSessions(): Promise<Array<Record<string, unknown>>> {
  const db = dbBridge.getDatabase();
  const res = db.exec(`SELECT ${SESSION_COLUMNS} FROM learning_session`);
  if (!res.length) return [];
  const columns = res[0].columns;
  return res[0].values.map((vals) => {
    const row: Record<string, unknown> = {};
    columns.forEach((col, idx) => { row[col] = vals[idx]; });
    return row;
  });
}

async function restoreSessions(rows: Array<Record<string, unknown>>): Promise<void> {
  const db = dbBridge.getDatabase();
  db.run('DELETE FROM learning_session');
  for (const row of rows) {
    const keys = SESSION_COLUMNS.split(', ');
    db.run(
      `INSERT INTO learning_session (${SESSION_COLUMNS}) VALUES (${keys.map(() => '?').join(', ')})`,
      keys.map((key) => row[key] ?? null)
    );
  }
  await dbBridge.persist();
}

test('métricas F1: la semilla demo registra ended_at en todas sus sesiones completadas', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  const res = db.exec(
    "SELECT id, ended_at FROM learning_session WHERE status = 'completed' AND ended_at IS NULL"
  );
  const withoutEndedAt = res.length ? res[0].values.length : 0;
  assert.strictEqual(withoutEndedAt, 0, 'Ninguna sesión demo completada puede quedar sin ended_at');
  const demo = db.exec("SELECT id, ended_at FROM learning_session WHERE id IN ('s1', 's2', 's3', 's4', 's5')");
  assert.strictEqual(demo[0].values.length, 5, 'Las 5 sesiones demo s1–s5 existen');
  for (const row of demo[0].values) {
    assert.ok(row[1], `La sesión demo ${row[0]} debe llevar ended_at`);
  }
});

test('métricas F1: KPIs, hoy, serie diaria, racha, minutos, analítica y recientes excluyen canceladas y activas con trabajo', async () => {
  await dbBridge.init();
  const backup = await backupSessions();
  const db = dbBridge.getDatabase();

  try {
    db.run('DELETE FROM learning_session');
    // Dos días reales de estudio: hoy (30 min, 5 tarjetas + 2 preguntas) y
    // ayer (20 min, 3 tarjetas).
    db.run(
      `INSERT INTO learning_session (${SESSION_COLUMNS}) VALUES
       ('m-completed-today', 'c1-react', NULL, 'resource', datetime('now'), datetime('now', '+30 minutes'), 30, 0, 'flashcards', 5, 2, 1, 'completed')`
    );
    db.run(
      `INSERT INTO learning_session (${SESSION_COLUMNS}) VALUES
       ('m-completed-yesterday', 'c1-react', NULL, 'resource', datetime('now', '-1 day'), datetime('now', '-1 day', '+20 minutes'), 20, 0, 'flashcards', 3, 0, 0, 'completed')`
    );
    // Cancelada CON trabajo registrado (60 min, 10 tarjetas, 5 preguntas):
    // su duración queda como historia, pero no es estudio.
    db.run(
      `INSERT INTO learning_session (${SESSION_COLUMNS}) VALUES
       ('m-cancelled-today', 'c1-react', NULL, 'resource', datetime('now'), datetime('now', '+60 minutes'), 60, 0, 'flashcards', 10, 5, 4, 'cancelled')`
    );
    // Activa CON trabajo registrado (30 min, 8 tarjetas): tampoco es estudio.
    db.run(
      `INSERT INTO learning_session (${SESSION_COLUMNS}) VALUES
       ('m-active-today', 'c1-react', NULL, 'resource', datetime('now'), NULL, 30, 0, 'flashcards', 8, 0, 0, 'active')`
    );
    // Completada SIN ended_at (legado) hace 2 días: si contara, la racha
    // sería de 3 días; excluida, es de 2.
    db.run(
      `INSERT INTO learning_session (${SESSION_COLUMNS}) VALUES
       ('m-legacy-completed', 'c1-react', NULL, 'resource', datetime('now', '-2 days'), NULL, 40, 0, 'flashcards', 7, 0, 0, 'completed')`
    );

    const kpis = await dao.getKPIs();
    assert.strictEqual(kpis.total_study_hours, 0.8, 'KPIs: solo 50 minutos completados (30 + 20)');
    assert.strictEqual(kpis.active_streak_days, 2, 'Racha: hoy y ayer; la legada sin ended_at no alarga la racha');

    const today = await dao.getTodayStudySummary();
    assert.strictEqual(today.flashcards_reviewed, 5, 'Hoy: solo las tarjetas de la sesión completada');
    assert.strictEqual(today.questions_answered, 2, 'Hoy: solo las preguntas de la sesión completada');
    assert.strictEqual(today.correct_answers, 1, 'Hoy: solo los aciertos de la sesión completada');
    assert.strictEqual(today.items_reviewed, 7, 'Hoy: 5 tarjetas + 2 preguntas');

    const series = await dao.getDailyActivitySeries('7d');
    assert.strictEqual(series.length, 7);
    assert.strictEqual(
      series.reduce((acc, point) => acc + point.minutes, 0),
      50,
      'Serie diaria: 50 minutos en total, sin canceladas ni activas ni legadas'
    );
    const todayPoint = series[series.length - 1];
    assert.strictEqual(todayPoint.minutes, 30, 'Serie diaria: hoy suma 30 minutos');
    assert.strictEqual(todayPoint.reviews, 7, 'Serie diaria: hoy suma 7 repasos');

    assert.strictEqual(await dao.getActiveStreak(), 2, 'La racha excluye canceladas, activas y completadas sin ended_at');
    assert.strictEqual(await dao.getStudyMinutesSince(), 50, 'Minutos: solo completadas con ended_at');
    const sinceTwoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
      .toISOString().slice(0, 19).replace('T', ' ');
    assert.strictEqual(
      await dao.getStudyMinutesSince(sinceTwoDaysAgo),
      50,
      'Minutos desde hace 2 días: la legada sin ended_at sigue sin contar'
    );

    const analytics = await dao.getSessionsForAnalytics();
    assert.deepStrictEqual(
      analytics.map((s) => s.id).sort(),
      ['m-completed-today', 'm-completed-yesterday'],
      'Analítica: solo completadas con ended_at'
    );
    const recent = await dao.getRecentStudySessions(10);
    assert.deepStrictEqual(
      recent.map((s) => s.id).sort(),
      ['m-completed-today', 'm-completed-yesterday'],
      'Recientes: solo completadas con ended_at'
    );

    // La cancelada sigue siendo historia: su duración no se borra.
    const cancelled = await dao.getStudySessionById('m-cancelled-today');
    assert.strictEqual(cancelled?.status, 'cancelled');
    assert.strictEqual(cancelled?.duration_minutes, 60, 'cancelStudySession conserva duration_minutes como historia');
    assert.strictEqual(cancelled?.cards_reviewed, 10);

    // Las lecturas de ciclo de vida NO usan el predicado: la sesión activa
    // se sigue pudiendo reanudar y leer por id.
    const active = await dao.getActiveStudySession();
    assert.strictEqual(active?.id, 'm-active-today', 'getActiveStudySession no filtra por el predicado de métricas');
    assert.strictEqual((await dao.getStudySessionById('m-legacy-completed'))?.status, 'completed');
  } finally {
    await restoreSessions(backup);
  }
});

test('métricas F2: la migración reconstruye ended_at en una BD legado al importarla', async () => {
  await dbBridge.init();
  const originalBytes = dbBridge.exportDatabase();

  const initSqlJs = (await import('sql.js')).default;
  const SQL = await initSqlJs();
  const legacy = new SQL.Database(originalBytes);
  // Completada antigua sin ended_at: debe reconstruirse como
  // started_at + duration_minutes (s1: 45 min).
  legacy.run("UPDATE learning_session SET ended_at = NULL WHERE id = 's1'");
  // Cancelada y activa sin ended_at: no se tocan.
  legacy.run(
    `INSERT INTO learning_session (${SESSION_COLUMNS}) VALUES
     ('mig-cancelled', 'c1-react', NULL, 'resource', datetime('now', '-1 day'), NULL, 60, 0, 'flashcards', 10, 0, 0, 'cancelled')`
  );
  legacy.run(
    `INSERT INTO learning_session (${SESSION_COLUMNS}) VALUES
     ('mig-active', 'c1-react', NULL, 'resource', datetime('now'), NULL, 15, 0, 'flashcards', 2, 0, 0, 'active')`
  );
  // Completada sin started_at interpretable: queda NULL, nunca se inventa.
  legacy.run(
    `INSERT INTO learning_session (${SESSION_COLUMNS}) VALUES
     ('mig-no-start', 'c1-react', NULL, 'resource', NULL, NULL, 30, 0, 'flashcards', 1, 0, 0, 'completed')`
  );
  legacy.run(
    `INSERT INTO learning_session (${SESSION_COLUMNS}) VALUES
     ('mig-bad-start', 'c1-react', NULL, 'resource', 'no-es-fecha', NULL, 30, 0, 'flashcards', 1, 0, 0, 'completed')`
  );
  const legacyBytes = legacy.export();
  legacy.close();

  try {
    await dbBridge.importDatabase(legacyBytes);
    const db = dbBridge.getDatabase();

    const backfilled = db.exec(
      "SELECT ended_at, datetime(started_at, '+45 minutes') FROM learning_session WHERE id = 's1'"
    );
    assert.strictEqual(
      String(backfilled[0].values[0][0]),
      String(backfilled[0].values[0][1]),
      'La completada sin ended_at se reconstruye como started_at + 45 minutos'
    );

    const untouched = db.exec(
      "SELECT id, ended_at FROM learning_session WHERE id IN ('mig-cancelled', 'mig-active', 'mig-no-start', 'mig-bad-start') ORDER BY id"
    );
    for (const row of untouched[0].values) {
      assert.strictEqual(row[1], null, `La sesión ${row[0]} debe seguir sin ended_at`);
    }

    // Y la sesión reconstruida ya cuenta como estudio.
    const analytics = await dao.getSessionsForAnalytics();
    assert.ok(analytics.some((s) => s.id === 's1'), 'Tras el backfill, s1 vuelve a contar en analítica');

    // Idempotencia: reimportar la base ya migrada no cambia ended_at.
    const migratedBytes = dbBridge.exportDatabase();
    await dbBridge.importDatabase(migratedBytes);
    const again = dbBridge.getDatabase().exec("SELECT ended_at FROM learning_session WHERE id = 's1'");
    assert.strictEqual(
      String(again[0].values[0][0]),
      String(backfilled[0].values[0][0]),
      'El backfill es idempotente: no reescribe un ended_at ya reconstruido'
    );
  } finally {
    await dbBridge.importDatabase(originalBytes);
  }
});

test('métricas F2: un respaldo JSON antiguo no reintroduce completadas sin ended_at (restore)', async () => {
  await dbBridge.init();
  const original = generateJsonBackup();
  const mutated = JSON.parse(JSON.stringify(original)) as Record<string, any[]>;
  (mutated['learning_session'] as any[]).push(
    {
      id: 'rb-legacy', resource_id: 'c1-react', lesson_id: null, scope: 'resource',
      started_at: '2026-01-05 10:00:00', ended_at: null, duration_minutes: 30,
      inactive_seconds: 0, mode: 'flashcards', cards_reviewed: 3,
      questions_answered: 0, correct_answers: 0, status: 'completed'
    },
    {
      id: 'rb-cancelled', resource_id: 'c1-react', lesson_id: null, scope: 'resource',
      started_at: '2026-01-05 11:00:00', ended_at: null, duration_minutes: 60,
      inactive_seconds: 0, mode: 'flashcards', cards_reviewed: 10,
      questions_answered: 0, correct_answers: 0, status: 'cancelled'
    },
    {
      id: 'rb-no-start', resource_id: 'c1-react', lesson_id: null, scope: 'resource',
      started_at: null, ended_at: null, duration_minutes: 20,
      inactive_seconds: 0, mode: 'flashcards', cards_reviewed: 1,
      questions_answered: 0, correct_answers: 0, status: 'completed'
    },
    {
      id: 'rb-bad-start', resource_id: 'c1-react', lesson_id: null, scope: 'resource',
      started_at: 'no-es-fecha', ended_at: null, duration_minutes: 20,
      inactive_seconds: 0, mode: 'flashcards', cards_reviewed: 1,
      questions_answered: 0, correct_answers: 0, status: 'completed'
    }
  );

  try {
    await importJsonBackup(mutated);
    const db = dbBridge.getDatabase();
    const rows = db.exec(
      "SELECT id, ended_at FROM learning_session WHERE id IN ('rb-legacy', 'rb-cancelled', 'rb-no-start', 'rb-bad-start') ORDER BY id"
    );
    const byId = new Map<string, unknown>();
    for (const row of rows[0].values) byId.set(String(row[0]), row[1]);

    assert.strictEqual(byId.get('rb-legacy'), '2026-01-05 10:30:00', 'El restore reconstruye ended_at como started_at + duración');
    assert.strictEqual(byId.get('rb-cancelled'), null, 'La cancelada restaurada sigue sin ended_at');
    assert.strictEqual(byId.get('rb-no-start'), null, 'Sin started_at no se inventa ended_at');
    assert.strictEqual(byId.get('rb-bad-start'), null, 'Con started_at ilegible no se inventa ended_at');

    const analytics = await dao.getSessionsForAnalytics();
    assert.ok(analytics.some((s) => s.id === 'rb-legacy'), 'Tras el restore, la sesión reconstruida cuenta en analítica');
    assert.ok(!analytics.some((s) => s.id === 'rb-no-start' || s.id === 'rb-bad-start'));
  } finally {
    await importJsonBackup(original);
  }
});

test('métricas F2: un respaldo JSON antiguo no reintroduce completadas sin ended_at (merge)', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();

  const incoming: Record<string, any[]> = {
    learning_session: [
      {
        id: 'mg-legacy', resource_id: 'c1-react', lesson_id: null, scope: 'resource',
        started_at: '2026-01-06 09:00:00', ended_at: null, duration_minutes: 45,
        inactive_seconds: 0, mode: 'mixed', cards_reviewed: 4,
        questions_answered: 2, correct_answers: 1, status: 'completed'
      },
      {
        id: 'mg-cancelled', resource_id: 'c1-react', lesson_id: null, scope: 'resource',
        started_at: '2026-01-06 10:00:00', ended_at: null, duration_minutes: 15,
        inactive_seconds: 0, mode: 'flashcards', cards_reviewed: 2,
        questions_answered: 0, correct_answers: 0, status: 'cancelled'
      }
    ]
  };

  try {
    const result = await importJsonBackupMerge(incoming, { mode: 'add-only' });
    assert.strictEqual(result.created, 2, 'El merge crea las dos sesiones nuevas');

    const rows = db.exec(
      "SELECT id, ended_at FROM learning_session WHERE id IN ('mg-legacy', 'mg-cancelled') ORDER BY id"
    );
    const byId = new Map<string, unknown>();
    for (const row of rows[0].values) byId.set(String(row[0]), row[1]);
    assert.strictEqual(byId.get('mg-legacy'), '2026-01-06 09:45:00', 'El merge reconstruye ended_at como started_at + duración');
    assert.strictEqual(byId.get('mg-cancelled'), null, 'La cancelada fusionada sigue sin ended_at');

    const analytics = await dao.getSessionsForAnalytics();
    assert.ok(analytics.some((s) => s.id === 'mg-legacy'), 'Tras el merge, la sesión reconstruida cuenta en analítica');
    assert.ok(!analytics.some((s) => s.id === 'mg-cancelled'));
  } finally {
    db.run("DELETE FROM learning_session WHERE id IN ('mg-legacy', 'mg-cancelled')");
    await dbBridge.persist();
  }
});
