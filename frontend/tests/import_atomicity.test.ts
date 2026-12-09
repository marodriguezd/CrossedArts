/**
 * G1 + G2 — Atomicidad de la importación y validación del paquete de curso.
 *
 * G1: `importCoursePackage` e `importDocument` insertaban varias filas y solo
 * al final hacían `persist()`; si un INSERT intermedio fallaba, la mutación
 * parcial quedaba en memoria y el siguiente `persist()` la consolidaba.
 * Ahora las dos escriben dentro de UNA transacción con ROLLBACK.
 *
 * G2: `validateCoursePackage` no validaba los campos obligatorios de lección,
 * el `practiceWork.lesson_id`, los ids duplicados ni la versión exacta 1.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { dbBridge } from '../src/db/sqliteBridge.ts';
import { dao } from '../src/db/dao.ts';
import {
  COURSE_PACKAGE_FORMAT,
  COURSE_PACKAGE_VERSION,
  validateCoursePackage,
  type CoursePackage
} from '../src/services/coursePackage.ts';

function samplePackage(prefix: string, overrides: Partial<CoursePackage> = {}): CoursePackage {
  return {
    format: COURSE_PACKAGE_FORMAT,
    version: COURSE_PACKAGE_VERSION,
    exportedAt: '2026-10-06T00:00:00.000Z',
    resource: { id: `${prefix}-res`, title: 'Curso de muestra', type: 'course', category: 'General' },
    course: { difficulty: 'BEGINNER', total_lessons: 1 },
    book: null,
    modules: [{ id: `${prefix}-mod`, title: 'Módulo 1', order_index: 1 }],
    lessons: [
      {
        id: `${prefix}-les`,
        module_id: `${prefix}-mod`,
        title: 'Lección 1',
        content: 'Contenido',
        order_index: 1,
        duration_minutes: 10,
        lesson_type: 'VIDEO',
        media_url: null
      }
    ],
    practiceWork: [
      { id: `${prefix}-pw`, title: 'Ejercicio', kind: 'exercise', status: 'PLANNED', lesson_id: `${prefix}-les` }
    ],
    ...overrides
  };
}

const countWhere = (db: ReturnType<typeof dbBridge.getDatabase>, sql: string, params: unknown[]): number => {
  const res = db.exec(sql, params as never[]);
  return res.length ? Number(res[0].values[0][0]) : 0;
};

/** Hace fallar `db.run` solo en la sentencia indicada, para simular un fallo a mitad de escritura. */
function failOn(db: ReturnType<typeof dbBridge.getDatabase>, needle: string): () => void {
  const originalRun = db.run.bind(db);
  const failing = ((sql: string, params?: unknown[]) => {
    if (typeof sql === 'string' && sql.includes(needle)) {
      throw new Error(`Fallo simulado en: ${needle}`);
    }
    return (originalRun as (sql: string, params?: unknown[]) => unknown)(sql, params);
  }) as typeof db.run;
  db.run = failing;
  return () => {
    db.run = originalRun;
  };
}

/* -------------------------------------------------------------------------- */
/* 40.x — G2: validación del paquete                                           */
/* -------------------------------------------------------------------------- */

test('40.1 validateCoursePackage exige la versión exacta 1', () => {
  const v0 = samplePackage('v0', { version: 0 });
  assert.equal(validateCoursePackage(v0).valid, false);
  assert.match(validateCoursePackage(v0).error || '', /versión válida/i);

  const v15 = samplePackage('v15', { version: 1.5 });
  assert.equal(validateCoursePackage(v15).valid, false);
  assert.match(validateCoursePackage(v15).error || '', /versión válida/i);

  const v2 = samplePackage('v2', { version: 2 });
  assert.equal(validateCoursePackage(v2).valid, false);
  assert.match(validateCoursePackage(v2).error || '', /versión más moderna/i);

  assert.equal(validateCoursePackage(samplePackage('v1')).valid, true);
});

test('40.2 validateCoursePackage exige los campos obligatorios de lección', () => {
  const noTitle = samplePackage('lt');
  (noTitle.lessons[0] as any).title = '   ';
  assert.equal(validateCoursePackage(noTitle).valid, false);

  const negativeDuration = samplePackage('ld');
  (negativeDuration.lessons[0] as any).duration_minutes = -5;
  assert.equal(validateCoursePackage(negativeDuration).valid, false);

  const textDuration = samplePackage('lt2');
  (textDuration.lessons[0] as any).duration_minutes = 'diez';
  assert.equal(validateCoursePackage(textDuration).valid, false);

  const emptyType = samplePackage('lty');
  (emptyType.lessons[0] as any).lesson_type = '';
  assert.equal(validateCoursePackage(emptyType).valid, false);

  const badOrder = samplePackage('lo');
  (badOrder.lessons[0] as any).order_index = 'primero';
  assert.equal(validateCoursePackage(badOrder).valid, false);
});

test('40.3 validateCoursePackage exige que practiceWork.lesson_id exista en el paquete', () => {
  const dangling = samplePackage('pw-dang');
  (dangling.practiceWork[0] as any).lesson_id = 'les-inexistente';
  assert.equal(validateCoursePackage(dangling).valid, false);

  const unanchored = samplePackage('pw-null');
  (unanchored.practiceWork[0] as any).lesson_id = null;
  assert.equal(validateCoursePackage(unanchored).valid, true);

  assert.equal(validateCoursePackage(samplePackage('pw-ok')).valid, true);
});

test('40.4 validateCoursePackage rechaza ids duplicados dentro del paquete', () => {
  const dupLessons = samplePackage('dup-les');
  dupLessons.lessons.push({ ...dupLessons.lessons[0] });
  const dupLessonsResult = validateCoursePackage(dupLessons);
  assert.equal(dupLessonsResult.valid, false);
  assert.match(dupLessonsResult.error || '', /duplicado/i);

  const crossType = samplePackage('dup-cross');
  (crossType.lessons[0] as any).id = crossType.modules[0].id;
  assert.equal(validateCoursePackage(crossType).valid, false);

  const resourceClash = samplePackage('dup-res');
  (resourceClash.modules[0] as any).id = resourceClash.resource.id;
  assert.equal(validateCoursePackage(resourceClash).valid, false);
});

test('40.5 validateCoursePackage exige título y orden numérico en los módulos', () => {
  const noTitle = samplePackage('mod-t');
  (noTitle.modules[0] as any).title = '';
  assert.equal(validateCoursePackage(noTitle).valid, false);

  const badOrder = samplePackage('mod-o');
  (badOrder.modules[0] as any).order_index = 'primero';
  assert.equal(validateCoursePackage(badOrder).valid, false);
});

test('40.6 validateCoursePackage rechaza secciones de curso o libro mal formadas', () => {
  const badNumber = samplePackage('cb-num', { course: { total_lessons: 'muchas' as any } });
  assert.equal(validateCoursePackage(badNumber).valid, false);

  const both = samplePackage('cb-both', {
    course: { difficulty: 'BEGINNER' },
    book: { author: 'Alguien' }
  });
  assert.equal(validateCoursePackage(both).valid, false);
});

/* -------------------------------------------------------------------------- */
/* 40.x — G1: atomicidad                                                       */
/* -------------------------------------------------------------------------- */

test('40.7 importCoursePackage hace rollback si un INSERT intermedio falla', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  const pkg = samplePackage('atomic-pkg');

  const restore = failOn(db, 'INSERT INTO module');
  try {
    await assert.rejects(dao.importCoursePackage(pkg), /Fallo simulado/);
  } finally {
    restore();
  }

  // Ni rastro de la importación parcial: ni recurso, ni curso, ni módulos,
  // ni lecciones, ni trabajo práctico.
  assert.equal(countWhere(db, 'SELECT COUNT(*) FROM learning_resource WHERE id = ?', [pkg.resource.id]), 0);
  assert.equal(countWhere(db, 'SELECT COUNT(*) FROM course WHERE id = ?', [pkg.resource.id]), 0);
  assert.equal(countWhere(db, 'SELECT COUNT(*) FROM module WHERE id = ?', [pkg.modules[0].id]), 0);
  assert.equal(countWhere(db, 'SELECT COUNT(*) FROM lesson WHERE id = ?', [pkg.lessons[0].id]), 0);
  assert.equal(countWhere(db, 'SELECT COUNT(*) FROM practice_work WHERE id = ?', [pkg.practiceWork[0].id]), 0);

  // La base sigue sana y utilizable: el contenido previo no se tocó.
  assert.ok(await dao.getResourceDetail('c1-react'), 'El curso semilla debe seguir existiendo');
  const again = await dao.importCoursePackage(pkg);
  assert.equal(again.created, 4);
  try {
    assert.ok(await dao.getResourceDetail(pkg.resource.id));
  } finally {
    db.run('DELETE FROM learning_resource WHERE id = ?', [pkg.resource.id]);
    await dbBridge.persist();
  }
});

test('40.8 importCoursePackage rechaza módulos sin curso antes de escribir nada', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  // Módulos válidos, pero ni sección de curso ni fila de curso local a la
  // que colgarlos: module.course_id es FK a course(id).
  const pkg = samplePackage('nocourse', { course: null, book: null });

  // El idioma del DAO en tests es el inglés: el mensaje llega en inglés.
  await assert.rejects(dao.importCoursePackage(pkg), /does not exist/);
  assert.equal(countWhere(db, 'SELECT COUNT(*) FROM learning_resource WHERE id = ?', [pkg.resource.id]), 0);
  assert.equal(countWhere(db, 'SELECT COUNT(*) FROM module WHERE id = ?', [pkg.modules[0].id]), 0);
});

test('40.9 importDocument hace rollback si un INSERT de nota falla', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  const title = 'Documento atómico de prueba';
  const fingerprint = 'atomic-doc-fingerprint';

  const resourcesBefore = countWhere(db, 'SELECT COUNT(*) FROM learning_resource', []);
  const notesBefore = countWhere(db, 'SELECT COUNT(*) FROM note', []);

  const restore = failOn(db, 'INSERT INTO note');
  try {
    await assert.rejects(
      dao.importDocument({
        title,
        fileType: 'txt',
        fileName: 'atomico.txt',
        fingerprint,
        sections: [
          { title: 'Sección 1', content: 'Contenido uno' },
          { title: 'Sección 2', content: 'Contenido dos' },
          { title: 'Sección 3', content: 'Contenido tres' }
        ]
      }),
      /Fallo simulado/
    );
  } finally {
    restore();
  }

  // El recurso y el libro ya estaban insertados cuando falló la nota: el
  // rollback debe haberlos retirado también.
  assert.equal(countWhere(db, 'SELECT COUNT(*) FROM learning_resource', []), resourcesBefore);
  assert.equal(countWhere(db, 'SELECT COUNT(*) FROM note', []), notesBefore);
  assert.equal(
    countWhere(db, 'SELECT COUNT(*) FROM learning_resource WHERE title = ?', [title]),
    0
  );
});

test('40.10 importDocument sigue escribiendo todo en el camino feliz', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  const fingerprint = 'atomic-doc-ok-fingerprint';

  const resourceId = await dao.importDocument({
    title: 'Documento atómico correcto',
    fileType: 'md',
    fileName: 'correcto.md',
    fingerprint,
    sections: [
      { title: 'Primera', content: 'Contenido primero' },
      { title: 'Segunda', content: 'Contenido segundo' }
    ]
  });

  try {
    assert.ok(resourceId);
    assert.equal(
      countWhere(db, 'SELECT COUNT(*) FROM learning_resource WHERE id = ?', [resourceId]),
      1
    );
    assert.equal(
      countWhere(db, 'SELECT COUNT(*) FROM note WHERE resource_id = ?', [resourceId]),
      2
    );
  } finally {
    db.run('DELETE FROM note WHERE resource_id = ?', [resourceId]);
    db.run('DELETE FROM learning_resource WHERE id = ?', [resourceId]);
    await dbBridge.persist();
  }
});
