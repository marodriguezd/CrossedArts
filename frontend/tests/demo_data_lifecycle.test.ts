import test from 'node:test';
import assert from 'node:assert/strict';
import { dbBridge } from '../src/db/sqliteBridge.ts';
import { dao } from '../src/db/dao.ts';
import { getDemoPresetSql } from '../src/db/demoPresets.ts';
import {
  countAllDataRows,
  countDemoRows,
  listDemoResourceIds,
  readDemoManifest
} from '../src/db/demoManifest.ts';

function count(db: ReturnType<typeof dbBridge.getDatabase>, sql: string): number {
  const res = db.exec(sql);
  return res.length && res[0].values.length ? Number(res[0].values[0][0]) || 0 : 0;
}

test('Demo lifecycle: loading a preset captures the manifest over every seeded row', async () => {
  await dbBridge.init();
  await dbBridge.loadDemoPreset('full');
  const db = dbBridge.getDatabase();

  const manifest = readDemoManifest(db);
  assert.ok(manifest.size > 0, 'El manifiesto debe existir tras cargar un preset');
  // La captura cubre TODAS las filas de datos: en una base recién construida
  // con el preset, cada fila presente es demo por construcción.
  assert.equal(countDemoRows(db), countAllDataRows(db));
  assert.deepEqual(
    new Set(listDemoResourceIds(db)),
    new Set(['c1-react', 'c2-python', 'c3-sqlite', 'b1-deepwork', 'b2-pragmatic', 'b3-atomic', 'r1-srs', 'r2-sql'])
  );
  assert.ok(await dao.hasDemoData());
});

test('Demo lifecycle: data created by the user after loading a preset is NOT marked demo', async () => {
  await dbBridge.loadDemoPreset('full');
  const db = dbBridge.getDatabase();
  const demoRowsBefore = countDemoRows(db);

  const created = await dao.createCourse({ title: 'Curso propio del usuario', category: 'Prueba' });
  assert.ok(created.id);
  await dao.addNote({ id: 'nota-propia-1', resource_id: null, title: 'Nota propia', content: 'Contenido propio', tags: '' });

  assert.equal(countDemoRows(db), demoRowsBefore, 'El manifiesto no crece con datos del usuario');
  assert.ok(!listDemoResourceIds(db).includes(created.id!), 'El curso del usuario no es demo');
});

test('Demo lifecycle: removeDemoData deletes only demo rows and preserves user data', async () => {
  await dbBridge.loadDemoPreset('full');
  const db = dbBridge.getDatabase();

  const created = await dao.createCourse({ title: 'Curso que debe sobrevivir', category: 'Prueba' });
  assert.ok(created.id);
  await dao.addNote({ id: 'nota-propia-2', resource_id: null, title: 'Nota que sobrevive', content: 'Mía', tags: '' });
  // Una sesión del usuario (global, sin anclas) creada tras la demo.
  db.run(
    `INSERT INTO learning_session (id, resource_id, lesson_id, scope, started_at, ended_at, duration_minutes, status)
     VALUES ('sesion-propia-1', NULL, NULL, 'global', datetime('now'), datetime('now', '+20 minutes'), 20, 'completed')`
  );
  await dbBridge.persist();

  const removed = await dbBridge.removeDemoData();
  assert.ok(removed > 0, 'Debe borrar filas demo');

  const courses = await dao.getCourses();
  assert.deepEqual(courses.map((c) => c.id), [created.id], 'Solo queda el curso del usuario');
  const books = await dao.getBooks();
  assert.equal(books.length, 0, 'Los libros demo desaparecen');
  const notes = await dao.getNotes();
  assert.ok(notes.some((n) => n.title === 'Nota que sobrevive'), 'La nota del usuario sobrevive');
  assert.ok(!notes.some((n) => n.id === 'n1' || n.id === 'n2'), 'Las notas demo desaparecen');
  assert.equal(count(db, "SELECT COUNT(*) FROM learning_session WHERE id = 'sesion-propia-1'"), 1, 'La sesión del usuario sobrevive');
  assert.equal(count(db, 'SELECT COUNT(*) FROM learning_session'), 1, 'Las sesiones demo desaparecen');
  assert.equal(countDemoRows(db), 0, 'El manifiesto queda limpio');
  assert.ok(!(await dao.hasDemoData()));
  // La FK sigue íntegra tras el borrado selectivo.
  const fk = db.exec('PRAGMA foreign_key_check');
  assert.ok(!fk.length || fk[0].values.length === 0, 'Sin violaciones de FK');
});

test('Demo lifecycle: hasAnyData is true with ONLY a note (confirmation cannot be skipped)', async () => {
  await dbBridge.resetClean();
  assert.ok(!(await dao.hasAnyData()), 'Base limpia: sin datos');
  await dao.addNote({ id: 'nota-solitaria', resource_id: null, title: 'Solo una nota', content: 'Sin recursos', tags: '' });
  assert.ok(await dao.hasAnyData(), 'Una sola nota ya cuenta como datos existentes');
  await dbBridge.resetClean();
});

test('Demo lifecycle: demo sessions are dated in the past and keep the canonical predicate', async () => {
  for (const preset of ['full', 'ai_data', 'reading'] as const) {
    await dbBridge.loadDemoPreset(preset);
    const db = dbBridge.getDatabase();
    const res = db.exec(
      `SELECT id, started_at, ended_at, duration_minutes, status FROM learning_session`
    );
    assert.ok(res.length && res[0].values.length > 0, `El preset ${preset} trae sesiones`);
    for (const [id, startedAt, endedAt, duration, status] of res[0].values) {
      assert.ok(
        String(startedAt) < new Date().toISOString().slice(0, 10),
        `${preset}/${id}: la sesión demo no puede ser de hoy (${String(startedAt)})`
      );
      assert.equal(status, 'completed', `${preset}/${id}: sesión completada`);
      assert.ok(endedAt !== null, `${preset}/${id}: ended_at presente (predicado canónico)`);
      const expectedEnd = db.exec(
        `SELECT datetime(?, '+' || ? || ' minutes')`,
        [startedAt as string, duration as number]
      );
      assert.equal(
        String(endedAt),
        String(expectedEnd[0].values[0][0]),
        `${preset}/${id}: ended_at = started_at + duración`
      );
    }
  }
});

test('Demo lifecycle: a database with pre-manifest demo data is backfilled on import', async () => {
  // Base «legada»: demo cargada a mano, sin manifiesto (como antes de esta función).
  await dbBridge.resetClean();
  const db = dbBridge.getDatabase();
  db.run(getDemoPresetSql('reading'));
  await dbBridge.persist();
  assert.equal(countDemoRows(db), 0, 'La base legada no tiene manifiesto');

  const bytes = dbBridge.exportDatabase();
  await dbBridge.importDatabase(bytes);

  const after = dbBridge.getDatabase();
  assert.ok(countDemoRows(after) > 0, 'La importación retro-marca la demo legada');
  assert.deepEqual(new Set(listDemoResourceIds(after)), new Set(['b1-deepwork', 'b3-atomic']));

  const removed = await dbBridge.removeDemoData();
  assert.ok(removed > 0);
  const books = await dao.getBooks();
  assert.equal(books.length, 0, 'La demo legada retro-marcada también se puede quitar');
});

test('Demo lifecycle: fresh schema contains demo_manifest and resetClean empties it', async () => {
  await dbBridge.loadDemoPreset('ai_data');
  const db = dbBridge.getDatabase();
  const info = db.exec('PRAGMA table_info(demo_manifest)');
  const columns = info[0].values.map((row) => String(row[1]));
  assert.deepEqual(columns, ['id', 'table_name', 'row_id']);
  assert.ok(countDemoRows(db) > 0);
  await dbBridge.resetClean();
  assert.equal(countDemoRows(dbBridge.getDatabase()), 0, 'resetClean deja el manifiesto vacío');
});
