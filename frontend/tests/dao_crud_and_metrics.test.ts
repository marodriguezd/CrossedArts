import test from 'node:test';
import assert from 'node:assert';
import { dbBridge } from '../src/db/sqliteBridge.ts';
import { dao, setDaoLanguage } from '../src/db/dao.ts';
import { daoLang } from '../src/db/daoLanguage.ts';
import { resolveLocalDay } from '../src/services/localDate.ts';
import {
  generateDailyActivitySeries,
  extractUniqueTagsWithCounts,
  filterNotesByQueryAndTag,
  getStoredPlaybackSeconds
} from '../src/services/domainLogic.ts';

test('2.1 dao.getKPIs calculates metrics from relational tables accurately', async () => {
  await dbBridge.init();
  const kpis = await dao.getKPIs();

  assert.ok(kpis.total_resources >= 6, 'Total resources should be >= 6');
  assert.ok(kpis.completed_resources >= 2, 'Completed resources should be >= 2');
  assert.ok(kpis.total_study_hours > 0, 'Total study hours should be positive');
  assert.ok(kpis.active_streak_days >= 1, 'Active streak should be recorded');
  assert.ok(kpis.pending_reviews >= 0, 'Pending reviews should be a valid non-negative number');
});

test('2.2 dao.getCourses and getCourseById builds complete hierarchy with modules and lessons', async () => {
  const courses = await dao.getCourses();
  assert.ok(courses.length >= 3, 'Should retrieve at least 3 courses');

  const reactCourse = await dao.getCourseById('c1-react');
  assert.ok(reactCourse, 'React course must exist');
  assert.strictEqual(reactCourse?.title, 'React 18 & TypeScript Masterclass');
  assert.ok(reactCourse?.modules && reactCourse.modules.length > 0, 'Course must have modules');

  const firstModule = reactCourse.modules[0];
  assert.ok(firstModule.lessons && firstModule.lessons.length > 0, 'Module must contain lessons');
  assert.strictEqual(firstModule.lessons[0].id, 'l1');
  assert.strictEqual(firstModule.lessons[0].is_completed, true);
});

test('2.3 dao.toggleLessonCompleted updates lesson completion status in SQLite', async () => {
  const reactCourse = await dao.getCourseById('c1-react');
  assert.ok(reactCourse?.modules);
  const lessonToToggle = reactCourse.modules[0].lessons![2]; // l3 (initially false)
  assert.strictEqual(lessonToToggle.is_completed, false);

  await dao.toggleLessonCompleted(lessonToToggle.id, true);

  const updatedCourse = await dao.getCourseById('c1-react');
  const updatedLesson = updatedCourse!.modules![0].lessons![2];
  assert.strictEqual(updatedLesson.is_completed, true);

  // Revertir para mantener consistencia
  await dao.toggleLessonCompleted(lessonToToggle.id, false);
});

test('2.4 dao.getBooks and updateBookProgress updates pages and completes resource when finished', async () => {
  const books = await dao.getBooks();
  const deepWork = books.find(b => b.id === 'b1-deepwork');
  assert.ok(deepWork, 'Deep work book must exist');

  // Actualizar progreso a 152 / 304 páginas (50%)
  await dao.updateBookProgress('b1-deepwork', 152, 304);

  let updatedBooks = await dao.getBooks();
  let updatedBook = updatedBooks.find(b => b.id === 'b1-deepwork');
  assert.strictEqual(updatedBook?.current_page, 152);
  assert.strictEqual(updatedBook?.reading_percentage, 50.0);
  assert.strictEqual(updatedBook?.status, 'IN_PROGRESS');

  // Actualizar progreso al 100% (304 / 304)
  await dao.updateBookProgress('b1-deepwork', 304, 304);
  updatedBooks = await dao.getBooks();
  updatedBook = updatedBooks.find(b => b.id === 'b1-deepwork');
  assert.strictEqual(updatedBook?.reading_percentage, 100.0);
  assert.strictEqual(updatedBook?.status, 'COMPLETED');
});

test('2.5 dao.addNote safely handles quotes and escapes to prevent SQL injection', async () => {
  const injectionTitle = "Nota con comillas simples: 'O'Reilly' y caracteres raros: \"<>&;";
  const injectionContent = "Contenido con comillas 'test' y drop table attempt: '; DROP TABLE note; --";
  const tags = "seguridad, sql, test";

  await dao.addNote({
    title: injectionTitle,
    content: injectionContent,
    tags: tags
  });

  const notes = await dao.getNotes();
  const added = notes.find(n => n.title === injectionTitle);
  assert.ok(added, 'Note with single quotes must be inserted without SQL error');
  assert.strictEqual(added?.content, injectionContent);

  // Verificar que la tabla note no fue borrada
  assert.ok(notes.length >= 3, 'Notes table must remain intact');
});

test('2.6 dao.getKnowledgeGraph returns valid nodes and directional relations', async () => {
  const graph = await dao.getKnowledgeGraph();
  assert.ok(graph.nodes.length >= 6, 'Must contain at least 6 concept nodes');
  assert.ok(graph.edges.length >= 4, 'Must contain at least 4 concept relations');

  const reactNode = graph.nodes.find(n => n.name === 'React 18');
  assert.ok(reactNode, 'React 18 concept node must exist');

  const connection = graph.edges.find(e => e.source_id === 'cp1' && e.target_id === 'cp2');
  assert.ok(connection, 'Connection between React 18 and Virtual DOM must exist');
  assert.strictEqual(connection?.connection_type, 'references');
});

test('2.7 dao.getActiveStreak calculates real streak based on calendar days with sessions', async () => {
  const db = dbBridge.getDatabase();
  
  // Backup de sesiones existentes
  const existingSessions = db.exec('SELECT id, resource_id, lesson_id, scope, started_at, ended_at, duration_minutes, status FROM learning_session');
  
  try {
    // 1. Caso: Sin sesiones
    db.run('DELETE FROM learning_session');
    let streak = await dao.getActiveStreak();
    assert.strictEqual(streak, 0, 'Streak with no sessions must be 0');

    // 2. Caso: Una sesión hoy (completada, con ended_at: el predicado
    // canónico de estudio exige ambas cosas).
    db.run("INSERT INTO learning_session (id, resource_id, scope, started_at, ended_at, duration_minutes, status) VALUES ('test-s1', 'c1-react', 'resource', datetime('now'), datetime('now', '+30 minutes'), 30, 'completed')");
    streak = await dao.getActiveStreak();
    assert.strictEqual(streak, 1, 'Streak with one session today must be 1');

    // 3. Caso: Múltiples sesiones en el mismo día (hoy)
    db.run("INSERT INTO learning_session (id, resource_id, scope, started_at, ended_at, duration_minutes, status) VALUES ('test-s2', 'c1-react', 'resource', datetime('now'), datetime('now', '+45 minutes'), 45, 'completed')");
    streak = await dao.getActiveStreak();
    assert.strictEqual(streak, 1, 'Multiple sessions on the same calendar day count as 1 day towards streak');

    // 4. Caso: Días consecutivos (hoy, ayer, anteayer -> 3 días)
    db.run("INSERT INTO learning_session (id, resource_id, scope, started_at, ended_at, duration_minutes, status) VALUES ('test-s3', 'c1-react', 'resource', datetime('now', '-1 day'), datetime('now', '-1 day', '+25 minutes'), 25, 'completed')");
    db.run("INSERT INTO learning_session (id, resource_id, scope, started_at, ended_at, duration_minutes, status) VALUES ('test-s4', 'c1-react', 'resource', datetime('now', '-2 days'), datetime('now', '-2 days', '+60 minutes'), 60, 'completed')");
    streak = await dao.getActiveStreak();
    assert.strictEqual(streak, 3, 'Consecutive study days (today, yesterday, 2 days ago) must yield 3');

    // 5. Caso: Brecha/hueco en la racha (sesión hace 4 días no debe sumar si hay un hueco el día 3)
    db.run("INSERT INTO learning_session (id, resource_id, scope, started_at, ended_at, duration_minutes, status) VALUES ('test-s5', 'c1-react', 'resource', datetime('now', '-4 days'), datetime('now', '-4 days', '+30 minutes'), 30, 'completed')");
    streak = await dao.getActiveStreak();
    assert.strictEqual(streak, 3, 'Gap in study dates stops streak increment');

    // 6. Caso: Sin sesión HOY (día local), pero con sesión ayer y anteayer (racha de 2)
    //
    // El borrado usa el DÍA LOCAL, igual que la racha. Antes esta prueba borraba
    // por `date('now')` (UTC) mientras la racha se computaba por día UTC, de modo
    // que solo coincidía por casualidad: al caer la ejecución entre las 22:00 y
    // las 24:00 UTC, la sesión "de hoy" ya tenía fecha local del día siguiente y
    // la prueba medía una racha de 3 en lugar de 2. Ahora la prueba expresa su
    // intención en los mismos términos que la implementación y es determinista
    // en cualquier franja horaria.
    const { day: localToday, utcOffsetModifier } = resolveLocalDay();
    db.run('DELETE FROM learning_session WHERE date(started_at, ?) = ?', [utcOffsetModifier, localToday]);
    streak = await dao.getActiveStreak();
    assert.strictEqual(streak, 2, 'Streak counts backwards from yesterday if no session has been recorded yet today');

    // 7. Caso: una sesión sin minutos no convierte el día en día de estudio.
    //    La regla vive en `getActiveStreak` (`duration_minutes > 0`): la fila
    //    es completada y con `ended_at` a propósito, para que el test aísle
    //    la regla de los minutos y no el predicado de estudio.
    db.run("INSERT INTO learning_session (id, resource_id, scope, started_at, ended_at, duration_minutes, status) VALUES ('test-s0', 'c1-react', 'resource', datetime('now'), datetime('now'), 0, 'completed')");
    streak = await dao.getActiveStreak();
    assert.strictEqual(streak, 2, 'A zero-minute session must not count as a study day');
  } finally {
    // Restaurar sesiones originales
    db.run('DELETE FROM learning_session');
    if (existingSessions.length && existingSessions[0].values) {
      for (const row of existingSessions[0].values) {
        db.run(
          'INSERT INTO learning_session (id, resource_id, lesson_id, scope, started_at, ended_at, duration_minutes, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          row
        );
      }
    }
  }
});

test('2.8 dao parameterized methods prevent SQL injection across all query boundaries', async () => {
  const injectionId = "nonexistent' OR '1'='1";
  
  // getCourseById no debe ser vulnerable ni devolver cursos indebidos
  const course = await dao.getCourseById(injectionId);
  assert.strictEqual(course, null, 'Course search with injection string should return null');

  // reviewFlashcardSM2 no debe explotar con id malicioso
  await dao.reviewFlashcardSM2(injectionId, 5);

  // updateBookProgress con id que contenga comillas
  await dao.updateBookProgress("fake'id", 10, 100);
});

test('2.9 dao.updateBookProgress validates input, clamps pages, and updates resource status correctly', async () => {
  const books = await dao.getBooks();
  assert.ok(books.length > 0, 'Demo books must exist');
  const book = books[0];
  const total = book.page_count;

  // 1. Invalid totalPages rejects gracefully
  const invalidTotalRes = await dao.updateBookProgress(book.id, 10, 0);
  assert.strictEqual(invalidTotalRes.success, false);
  assert.ok(invalidTotalRes.error?.includes('páginas'));

  // 2. Set to 0 pages -> NOT_STARTED
  const zeroRes = await dao.updateBookProgress(book.id, 0, total);
  assert.strictEqual(zeroRes.success, true);
  let updated = (await dao.getBooks()).find(b => b.id === book.id);
  assert.strictEqual(updated?.current_page, 0);
  assert.strictEqual(updated?.reading_percentage, 0);
  assert.strictEqual(updated?.status, 'NOT_STARTED');

  // 3. Set below 0 clamps to 0 -> NOT_STARTED
  const negativeRes = await dao.updateBookProgress(book.id, -25, total);
  assert.strictEqual(negativeRes.success, true);
  updated = (await dao.getBooks()).find(b => b.id === book.id);
  assert.strictEqual(updated?.current_page, 0);
  assert.strictEqual(updated?.reading_percentage, 0);
  assert.strictEqual(updated?.status, 'NOT_STARTED');

  // 4. Set partial progress -> IN_PROGRESS
  const partialPage = Math.floor(total / 2);
  const partialRes = await dao.updateBookProgress(book.id, partialPage, total);
  assert.strictEqual(partialRes.success, true);
  updated = (await dao.getBooks()).find(b => b.id === book.id);
  assert.strictEqual(updated?.current_page, partialPage);
  const expectedPct = Math.round((partialPage / total) * 100);
  assert.strictEqual(updated?.reading_percentage, expectedPct);
  assert.strictEqual(updated?.status, 'IN_PROGRESS');

  // 5. Set completed (exact total) -> COMPLETED
  const completeRes = await dao.updateBookProgress(book.id, total, total);
  assert.strictEqual(completeRes.success, true);
  updated = (await dao.getBooks()).find(b => b.id === book.id);
  assert.strictEqual(updated?.current_page, total);
  assert.strictEqual(updated?.reading_percentage, 100);
  assert.strictEqual(updated?.status, 'COMPLETED');

  // 6. Set beyond total clamps to total -> COMPLETED
  const overflowRes = await dao.updateBookProgress(book.id, total + 500, total);
  assert.strictEqual(overflowRes.success, true);
  updated = (await dao.getBooks()).find(b => b.id === book.id);
  assert.strictEqual(updated?.current_page, total);
  assert.strictEqual(updated?.reading_percentage, 100);
  assert.strictEqual(updated?.status, 'COMPLETED');
});

test('2.10 domainLogic pure calculations for book progress and SM-2 work deterministically', async () => {
  const { calculateBookProgress, adjustBookPage, calculateSM2 } = await import('../src/services/domainLogic.ts');

  // Book progress pure calculations
  const invalid = calculateBookProgress(5, -1);
  assert.strictEqual(invalid.valid, false);

  const zero = calculateBookProgress(0, 100);
  assert.strictEqual(zero.valid, true);
  if (zero.valid) {
    assert.strictEqual(zero.data.clampedPage, 0);
    assert.strictEqual(zero.data.percentage, 0);
    assert.strictEqual(zero.data.status, 'NOT_STARTED');
  }

  const half = calculateBookProgress(50, 100);
  assert.strictEqual(half.valid, true);
  if (half.valid) {
    assert.strictEqual(half.data.clampedPage, 50);
    assert.strictEqual(half.data.percentage, 50);
    assert.strictEqual(half.data.status, 'IN_PROGRESS');
  }

  // adjustBookPage pure calculations
  assert.strictEqual(adjustBookPage(10, 15, 100), 25);
  assert.strictEqual(adjustBookPage(90, 25, 100), 100);
  assert.strictEqual(adjustBookPage(20, -50, 100), 0);
  assert.strictEqual(adjustBookPage(0, 50, 0), 0);

  // SM-2 pure calculations
  const initial = { repetitionCount: 0, intervalDays: 1, easeFactor: 2.5 };
  const firstPass = calculateSM2(initial, 4);
  assert.strictEqual(firstPass.repetitionCount, 1);
  assert.strictEqual(firstPass.intervalDays, 1);

  const secondPass = calculateSM2(firstPass, 5);
  assert.strictEqual(secondPass.repetitionCount, 2);
  assert.strictEqual(secondPass.intervalDays, 6);

  const failPass = calculateSM2(secondPass, 2);
  assert.strictEqual(failPass.repetitionCount, 0);
  assert.strictEqual(failPass.intervalDays, 1);
  assert.ok(failPass.easeFactor >= 1.3);
});

test('2.10b generateDailyActivitySeries: Generates continuous 7d/30d series filling empty days with zeros', () => {
  const history = [
    { date: '2026-10-02', minutes: 25, reviews: 15 },
    { date: '2026-10-04', minutes: 40, reviews: 30 }
  ];

  const series7d = generateDailyActivitySeries(history, '7d', '2026-10-04');
  assert.strictEqual(series7d.length, 7);
  assert.strictEqual(series7d[series7d.length - 1].date, '2026-10-04');
  assert.strictEqual(series7d[series7d.length - 1].minutes, 40);
  assert.strictEqual(series7d[series7d.length - 1].reviews, 30);

  // 2026-10-02 está 2 días antes de hoy
  const dayOct2 = series7d.find((p: any) => p.date === '2026-10-02');
  assert.ok(dayOct2);
  assert.strictEqual(dayOct2.minutes, 25);
  assert.strictEqual(dayOct2.reviews, 15);

  // 2026-10-03 no tenía actividad -> 0
  const dayOct3 = series7d.find((p: any) => p.date === '2026-10-03');
  assert.ok(dayOct3);
  assert.strictEqual(dayOct3.minutes, 0);
  assert.strictEqual(dayOct3.reviews, 0);

  const series30d = generateDailyActivitySeries(history, '30d', '2026-10-04');
  assert.strictEqual(series30d.length, 30);
});

test('2.11 dao.getDailyActivitySeries: Queries real learning sessions grouped by local calendar day', async () => {
  await dbBridge.init();
  const series7d = await dao.getDailyActivitySeries('7d');
  assert.strictEqual(series7d.length, 7);
  assert.ok(series7d.every((p: any) => typeof p.minutes === 'number' && typeof p.reviews === 'number'));

  const series30d = await dao.getDailyActivitySeries('30d');
  assert.strictEqual(series30d.length, 30);
});

test('2.12 extractUniqueTagsWithCounts: Extracts normalized tags, counts occurrences and ignores technical sha256 tags', () => {
  const sampleNotes: any[] = [
    { id: '1', title: 'N1', content: 'C1', tags: 'React, Hooks, typescript' },
    { id: '2', title: 'N2', content: 'C2', tags: 'react, state' },
    { id: '3', title: 'N3', content: 'C3', tags: 'TypeScript, sha256:abcd1234efgh' },
    { id: '4', title: 'N4', content: 'C4', tags: '' },
    { id: '5', title: 'N5', content: 'C5' }
  ];

  const result = extractUniqueTagsWithCounts(sampleNotes);

  // react (2), typescript (2), hooks (1), state (1)
  assert.strictEqual(result.length, 4);
  assert.deepStrictEqual(result.find(r => r.tag === 'react'), { tag: 'react', count: 2 });
  assert.deepStrictEqual(result.find(r => r.tag === 'typescript'), { tag: 'typescript', count: 2 });
  assert.deepStrictEqual(result.find(r => r.tag === 'hooks'), { tag: 'hooks', count: 1 });
  assert.deepStrictEqual(result.find(r => r.tag === 'state'), { tag: 'state', count: 1 });

  // No debe incluir sha256
  assert.strictEqual(result.some(r => r.tag.startsWith('sha256:')), false);
});

test('2.13 filterNotesByQueryAndTag: Filters accurately by tag, text query, and both combined', () => {
  const sampleNotes: any[] = [
    { id: '1', title: 'useEffect Guide', content: 'Guía de ciclo de vida', tags: 'react, hooks' },
    { id: '2', title: 'Zustand Store', content: 'Gestor de estado ligero', tags: 'react, state' },
    { id: '3', title: 'SQL Joins', content: 'Consultas relacionales', tags: 'sqlite, db' }
  ];

  // Sin filtros -> retorna todas
  assert.strictEqual(filterNotesByQueryAndTag(sampleNotes, '', null).length, 3);

  // Filtro por tag exacto
  const reactOnly = filterNotesByQueryAndTag(sampleNotes, '', 'react');
  assert.strictEqual(reactOnly.length, 2);
  assert.deepStrictEqual(reactOnly.map(n => n.id), ['1', '2']);

  const hooksOnly = filterNotesByQueryAndTag(sampleNotes, '', 'hooks');
  assert.strictEqual(hooksOnly.length, 1);
  assert.strictEqual(hooksOnly[0].id, '1');

  // Filtro por query y tag combinados
  const combined = filterNotesByQueryAndTag(sampleNotes, 'zustand', 'react');
  assert.strictEqual(combined.length, 1);
  assert.strictEqual(combined[0].id, '2');

  // Búsqueda que no coincide con el tag seleccionado
  const noMatch = filterNotesByQueryAndTag(sampleNotes, 'joins', 'react');
  assert.strictEqual(noMatch.length, 0);
});

test('2.14 getStoredPlaybackSeconds: Retrieves and validates stored playback seconds safely', () => {
  // Sin localStorage o entrada nula
  assert.strictEqual(getStoredPlaybackSeconds(''), null);
  assert.strictEqual(getStoredPlaybackSeconds('non-existent-lesson'), null);

  // Simular localStorage
  const originalLocalStorage = globalThis.localStorage;
  const store: Record<string, string> = {};
  (globalThis as any).localStorage = {
    getItem: (k: string) => store[k] || null,
    setItem: (k: string, v: string) => { store[k] = v; },
    removeItem: (k: string) => { delete store[k]; }
  };

  try {
    // Clave ausente
    assert.strictEqual(getStoredPlaybackSeconds('les-1'), null);

    // Clave con valor no numérico
    store['crossedarts-playback:les-1'] = 'invalid';
    assert.strictEqual(getStoredPlaybackSeconds('les-1'), null);

    // Clave con valor <= 0
    store['crossedarts-playback:les-1'] = '0';
    assert.strictEqual(getStoredPlaybackSeconds('les-1'), null);

    // Clave con valor numérico válido
    store['crossedarts-playback:les-1'] = '145.5';
    assert.strictEqual(getStoredPlaybackSeconds('les-1'), 145.5);
  } finally {
    if (originalLocalStorage) {
      (globalThis as any).localStorage = originalLocalStorage;
    } else {
      delete (globalThis as any).localStorage;
    }
  }
});

test('2.15 dao.toggleLessonCompleted and toggleModuleLessonsCompleted: Update lesson states and synchronize course totals', async () => {
  await dbBridge.init();

  const courses = await dao.getCourses();
  const reactCourse = courses.find(c => c.id === 'c1-react');
  assert.ok(reactCourse, 'El curso React debe existir');

  const fullCourse = await dao.getCourseById('c1-react');
  assert.ok(fullCourse?.modules?.[0]?.lessons?.[0], 'Debe tener al menos un módulo con lecciones');

  const targetModule = fullCourse.modules[0];
  const targetLesson = targetModule.lessons![0];

  // 1. Alternar lección individual
  await dao.toggleLessonCompleted(targetLesson.id, true);
  let updatedCourse = await dao.getCourseById('c1-react');
  let updatedLesson = updatedCourse?.modules?.[0]?.lessons?.find(l => l.id === targetLesson.id);
  assert.strictEqual(updatedLesson?.is_completed, true);
  assert.ok((updatedCourse?.completed_lessons || 0) >= 1);

  // 2. Alternar todas las lecciones del módulo a falso
  await dao.toggleModuleLessonsCompleted(targetModule.id, false);
  updatedCourse = await dao.getCourseById('c1-react');
  let modLessons = updatedCourse?.modules?.find(m => m.id === targetModule.id)?.lessons || [];
  assert.ok(modLessons.every(l => !l.is_completed), 'Todas las lecciones del módulo deben estar incompletas');

  // 3. Alternar todas las lecciones del módulo a verdadero
  await dao.toggleModuleLessonsCompleted(targetModule.id, true);
  updatedCourse = await dao.getCourseById('c1-react');
  modLessons = updatedCourse?.modules?.find(m => m.id === targetModule.id)?.lessons || [];
  assert.ok(modLessons.every(l => l.is_completed), 'Todas las lecciones del módulo deben estar completadas');
  assert.ok((updatedCourse?.completed_lessons || 0) >= modLessons.length);
});

test('2.16 dao.getCoursesWithModules loads entire course hierarchy in bounded O(1) queries', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  const origExec = db.exec.bind(db);
  let queryCount = 0;

  db.exec = (sql: string, params?: any[]) => {
    queryCount++;
    return origExec(sql, params);
  };

  try {
    const courses = await dao.getCoursesWithModules();
    assert.ok(courses.length >= 3, 'Debe devolver todos los cursos');
    for (const c of courses) {
      assert.ok(Array.isArray(c.modules), 'Cada curso debe tener módulos');
      if (c.id === 'c1-react') {
        assert.ok(c.modules.length > 0, 'React debe tener módulos');
        assert.ok(c.modules[0].lessons && c.modules[0].lessons.length > 0, 'Módulo debe tener lecciones');
      }
    }
    // Verificamos que el número de consultas SQL fue fijo (3 consultas: courses, modules, lessons) y no O(N)
    assert.strictEqual(queryCount, 3, 'Debe realizar exactamente 3 consultas SQL sin importar el número de cursos');
  } finally {
    db.exec = origExec;
  }
});

test('2.17 dao.getAllLearningResources uses batch loading without per-course N+1 calls', async () => {
  await dbBridge.init();
  const allResources = await dao.getAllLearningResources();
  assert.ok(allResources.courses.length >= 3);
  assert.ok(allResources.books.length >= 2);
  assert.ok(allResources.notes.length >= 1);
  assert.ok(allResources.flashcards.length >= 1);
  assert.ok(allResources.concepts.length >= 1);

  const reactCourse = allResources.courses.find(c => c.id === 'c1-react');
  assert.ok(reactCourse?.modules && reactCourse.modules.length > 0);
  assert.ok(reactCourse.modules[0].lessons && reactCourse.modules[0].lessons.length > 0);
});

test('2.18 dao.updateBookDetails keeps page, percentage and status coherent when the page count changes', async () => {
  await dbBridge.init();
  const books = await dao.getBooks();
  const book = books.find(b => b.id === 'b1-deepwork');
  assert.ok(book, 'El libro Deep Work debe existir');
  const total = book.page_count || 304;

  // Estado inicial conocido: mitad del libro → IN_PROGRESS.
  const startPage = Math.max(1, Math.floor(total / 2));
  await dao.updateBookProgress(book.id, startPage, total);
  let updated = (await dao.getBooks()).find(b => b.id === book.id);
  assert.strictEqual(updated?.status, 'IN_PROGRESS');

  // 1. REGRESIÓN: reducir el total por debajo de la página actual. Antes solo
  //    se recalculaba el porcentaje: la página seguía por encima del total y el
  //    estado quedaba IN_PROGRESS con pct = 100.
  const smaller = Math.max(1, Math.floor(startPage / 2));
  const shrink = await dao.updateBookDetails(book.id, { pageCount: smaller });
  assert.strictEqual(shrink.success, true);
  updated = (await dao.getBooks()).find(b => b.id === book.id);
  assert.strictEqual(updated?.current_page, smaller, 'la página se recorta al nuevo total');
  assert.strictEqual(updated?.reading_percentage, 100);
  assert.strictEqual(updated?.status, 'COMPLETED', 'pct = 100 ⇒ COMPLETED, igual que en updateBookProgress');

  // 2. Ampliar el total: el porcentaje baja y el estado vuelve a IN_PROGRESS.
  const bigger = smaller * 10;
  await dao.updateBookDetails(book.id, { pageCount: bigger });
  updated = (await dao.getBooks()).find(b => b.id === book.id);
  assert.strictEqual(updated?.current_page, smaller);
  assert.strictEqual(updated?.reading_percentage, Number(((smaller / bigger) * 100).toFixed(1)));
  assert.strictEqual(updated?.status, 'IN_PROGRESS');

  // 3. page_count inválido no escribe nada.
  const invalid = await dao.updateBookDetails(book.id, { pageCount: 0 });
  assert.strictEqual(invalid.success, false);

  // Estado conocido para el resto de la suite.
  await dao.updateBookProgress(book.id, total, total);
});

test('2.23 dao.getCourseById carga la jerarquía en un número acotado de consultas', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  const origExec = db.exec.bind(db);
  let queryCount = 0;
  db.exec = (sql: string, params?: any[]) => {
    queryCount++;
    return origExec(sql, params);
  };

  try {
    const course = await dao.getCourseById('c1-react');
    assert.ok(course, 'El curso React debe existir');
    assert.ok(course.modules && course.modules.length > 1, 'la jerarquía debe venir completa');
    assert.ok(course.modules!.some(m => m.lessons.length > 0), 'con sus lecciones');
    // 1 (curso) + 2 (módulos y lecciones agrupados). Antes: una consulta por
    // módulo, el N+1 que el estándar del test 2.17 ya vedaba para el camino
    // masivo.
    assert.strictEqual(queryCount, 3, 'Debe realizar exactamente 3 consultas sin importar el número de módulos');
  } finally {
    db.exec = origExec;
  }
});

test('2.19 dao.searchKnowledge encuentra títulos con tildes en las seis tablas', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();

  // Semilla con vocal acentuada en MAYÚSCULA: lo que `lower()` de SQLite no
  // pliega y por lo tanto no encontraba nunca.
  const created = await dao.createCourse({ title: 'Ética aplicada de la memoria' });
  assert.ok(created.success && created.id, 'el curso de prueba debe crearse');
  await dao.addNote({ title: 'Ética de las notas', content: 'Contenido con tilde: ÉTICA.' });
  const workId = await dao.addPracticeWork({ title: 'Ética del trabajo práctico' });
  const goalId = await dao.createGoal({ title: 'Ética de las metas', kind: 'custom' });

  const seedCourse = await dao.getCourseById('c1-react');
  const moduleId = seedCourse?.modules?.[0]?.id;
  assert.ok(moduleId, 'El curso semilla debe tener módulo');
  db.run('INSERT INTO lesson (id, module_id, title, order_index) VALUES (?, ?, ?, 999)', ['l-search-accents', moduleId, 'Ética de la atención']);
  db.run("INSERT INTO concept (id, name) VALUES ('concept-search-accents', 'Ética del concepto')");

  const expected: Array<[string, string]> = [
    ['course', 'Ética aplicada de la memoria'],
    ['note', 'Ética de las notas'],
    ['practice', 'Ética del trabajo práctico'],
    ['goal', 'Ética de las metas'],
    ['lesson', 'Ética de la atención'],
    ['concept', 'Ética del concepto']
  ];

  try {
    // Tres formas de la misma consulta: con tilde, sin tilde y en mayúsculas.
    for (const query of ['ética', 'etica', 'ÉTICA']) {
      const found = await dao.searchKnowledge(query, 200);
      for (const [type, title] of expected) {
        assert.ok(
          found.some(r => r.type === type && r.title === title),
          `La consulta "${query}" debe encontrar ${type} «${title}»`
        );
      }
    }

    // Una consulta sin coincidencias no devuelve la semilla por arte de magia.
    const none = await dao.searchKnowledge('ética falsísima innexistente');
    for (const [, title] of expected) {
      assert.ok(!none.some(r => r.title === title), 'Una consulta sin coincidencias no debe devolver la semilla');
    }
  } finally {
    db.run('DELETE FROM lesson WHERE id = ?', ['l-search-accents']);
    db.run("DELETE FROM concept WHERE id = 'concept-search-accents'");
    await dao.deleteCourse(created.id!);
    const note = (await dao.getNotes()).find(n => n.title === 'Ética de las notas');
    if (note) await dao.deleteNote(note.id);
    await dao.deletePracticeWork(workId);
    await dao.deleteGoal(goalId);
  }
});

test('2.20 dao.createModule y dao.addNote responden en el idioma activo', async () => {
  await dbBridge.init();
  const before = daoLang();

  setDaoLanguage('de');
  try {
    const noCourse = await dao.createModule({ courseId: '', title: 'Módulo de prueba' });
    assert.strictEqual(noCourse.success, false);
    assert.strictEqual(noCourse.error, 'Wähle einen Kurs aus.', 'el error sin curso sale del diccionario, no de un literal');

    const missing = await dao.createModule({ courseId: 'curso-que-no-existe', title: 'Módulo de prueba' });
    assert.strictEqual(missing.success, false);
    assert.strictEqual(missing.error, 'Der angegebene Kurs existiert nicht.');

    // El titular se deriva del contenido (AGENTS.md §3b), así que el texto
    // neutro del diccionario sólo aparece cuando no hay nada que derivar: es
    // justo el caso que este test necesita para comprobar el idioma activo.
    await dao.addNote({ content: '   \n  ' });
    const created = (await dao.getNotes()).find(n => n.title === 'Neue Notiz');
    assert.ok(created, 'el título por defecto debe redactarse en el idioma activo');
    await dao.deleteNote(created.id);
  } finally {
    setDaoLanguage(before);
  }
});

test('2.21 filterNotesByQueryAndTag es insensible a tildes en ambos sentidos', () => {
  const notes: any[] = [
    { id: '6', title: 'Ética aplicada', content: 'Notas sobre ÉTICA y memoria.', tags: 'ética, filosofía' }
  ];

  // La consulta se pliega a los dos lados: con tilde, sin tilde y en mayúsculas.
  for (const query of ['etica', 'Ética', 'ÉTICA', 'ética aplicada']) {
    assert.strictEqual(
      filterNotesByQueryAndTag(notes, query, null).length,
      1,
      `La consulta "${query}" debe encontrar la nota`
    );
  }
  assert.strictEqual(filterNotesByQueryAndTag(notes, 'quimica', null).length, 0);

  // La etiqueta seleccionada sigue siendo una comparación exacta.
  assert.strictEqual(filterNotesByQueryAndTag(notes, '', 'ética').length, 1);
  assert.strictEqual(filterNotesByQueryAndTag(notes, '', 'etica').length, 0, 'la etiqueta elegida no se difumina');
});

test('2.22 dao lee la misma nota de la misma manera por todos los caminos', async () => {
  await dbBridge.init();
  await dao.addNote({ title: 'Nota de mapeo', content: 'Contenido de prueba.', tags: 'prueba' });

  try {
    const listed = (await dao.getNotes()).find(n => n.title === 'Nota de mapeo');
    assert.ok(listed, 'la nota debe aparecer en el listado');

    const byId = await dao.getNoteById(listed.id);
    assert.ok(byId, 'la nota debe encontrarse por id');
    assert.deepStrictEqual(byId, listed, 'getNotes() y getNoteById() deben devolver el mismo objeto para la misma fila');

    // La divergencia real: un camino devolvía `null` y el otro `undefined`
    // para los opcionales, mientras el tipo declara `resource_id?: string`.
    assert.strictEqual(listed.resource_id, undefined, 'un opcional ausente es undefined, no null');
    assert.strictEqual(listed.lesson_id, undefined);
    assert.strictEqual(typeof listed.created_at, 'string', 'los textos llegan coercionados');
  } finally {
    const leftover = (await dao.getNotes()).find(n => n.title === 'Nota de mapeo');
    if (leftover) await dao.deleteNote(leftover.id);
  }
});

test('2.24 dao lee un curso y un libro legados igual por todos los caminos', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();

  // Fila heredada: la app actual siempre escribe `category` y `status`, pero
  // una base antigua los dejó NULL. Los dos caminos de lectura deben coincidir
  // y resolver el NULL al default declarado por el esquema.
  db.run("INSERT INTO learning_resource (id, title, type) VALUES ('legacy-map-course', 'Curso Legado Mapeo', 'course')");
  db.run('INSERT INTO course (id) VALUES (?)', ['legacy-map-course']);
  db.run("INSERT INTO learning_resource (id, title, type) VALUES ('legacy-map-book', 'Libro Legado Mapeo', 'book')");
  db.run('INSERT INTO book (id) VALUES (?)', ['legacy-map-book']);
  await dbBridge.persist();

  try {
    const listed = (await dao.getCourses()).find(c => c.id === 'legacy-map-course');
    const byId = await dao.getCourseById('legacy-map-course');
    assert.ok(listed, 'el curso legado aparece en el listado');
    assert.ok(byId, 'el curso legado se encuentra por id');

    const { modules, ...courseFields } = byId;
    assert.deepStrictEqual(listed, courseFields, 'getCourses() y getCourseById() leen la misma fila igual');

    // Un NULL heredado significa el default del esquema: la UI hace
    // `course.category.toLowerCase()` y un null la tumbaría.
    assert.strictEqual(listed.category, 'General');
    assert.strictEqual(listed.status, 'NOT_STARTED');
    assert.strictEqual(listed.difficulty, 'BEGINNER');
    assert.strictEqual(listed.description, undefined, 'un opcional ausente es undefined, no null');

    const book = (await dao.getBooks()).find(b => b.id === 'legacy-map-book');
    assert.ok(book, 'el libro legado aparece en el listado');
    assert.deepStrictEqual(book, await dao.getBookById('legacy-map-book'), 'getBooks() y getBookById() leen la misma fila igual');
    assert.strictEqual(book.page_count, undefined, 'un número de páginas desconocido no se convierte en 0');
    assert.strictEqual(book.reading_percentage, 0, 'el porcentaje declarado no opcional sí cae al default numérico');
  } finally {
    db.run("DELETE FROM learning_resource WHERE id IN ('legacy-map-course', 'legacy-map-book')");
    await dbBridge.persist();
  }
});

test('2.25 dao lee la misma tarjeta igual por los tres caminos', async () => {
  await dbBridge.init();
  const db = dbBridge.getDatabase();
  const created = await dao.createFlashcard({
    resource_id: 'c1-react',
    lesson_id: 'l1',
    front: '¿Una sola proyección?',
    back: 'Sí: mapFlashcardRow.'
  });
  assert.ok(created.success && created.id, 'la tarjeta de prueba se crea');

  // Vencida ayer: el camino de repaso no depende de que el reloj no cruce un segundo.
  db.run("UPDATE flashcard SET due_date = datetime('now', '-1 day') WHERE id = ?", [created.id]);

  try {
    const listed = (await dao.getFlashcards()).find(c => c.id === created.id);
    const due = (await dao.getDueFlashcards()).find(c => c.id === created.id);
    const byLesson = (await dao.getFlashcardsForLesson('l1')).find(c => c.id === created.id);

    assert.ok(listed && due && byLesson, 'la tarjeta se lee por listado, por vencimiento y por lección');
    assert.deepStrictEqual(due, listed, 'getDueFlashcards() y getFlashcards() leen la misma fila igual');
    assert.deepStrictEqual(byLesson, listed, 'la lectura por lección no pierde ni reordena columnas');
    assert.strictEqual(listed.extra_data, undefined);
    assert.strictEqual(listed.last_reviewed, undefined);
    assert.strictEqual(listed.interval_days, 1);
  } finally {
    await dao.deleteFlashcard(created.id!);
  }
});

test('2.26 dao lee un fragmento igual desde la nota y desde el detalle del recurso', async () => {
  await dbBridge.init();
  await dao.addNote({
    resource_id: 'r1-srs',
    title: 'Fragmento de mapeo',
    content: 'Texto del fragmento.',
    tags: ''
  });

  try {
    const note = (await dao.getNotes()).find(n => n.title === 'Fragmento de mapeo');
    assert.ok(note, 'la nota debe existir');

    const detail = await dao.getResourceDetail('r1-srs');
    assert.ok(detail, 'el recurso de la nota debe tener detalle');
    const fragment = detail.fragments.find(f => f.id === note.id);
    assert.ok(fragment, 'la nota aparece como fragmento del recurso');

    // Los dos caminos leen la MISMA fila de `note`: antes uno colapsaba la
    // cadena vacía a undefined y el otro la conservaba.
    assert.deepStrictEqual(fragment, {
      id: note.id,
      title: note.title,
      content: note.content,
      tags: note.tags,
      created_at: note.created_at
    });
    assert.strictEqual(fragment.tags, '');
  } finally {
    const leftover = (await dao.getNotes()).find(n => n.title === 'Fragmento de mapeo');
    if (leftover) await dao.deleteNote(leftover.id);
  }
});

test('2.27 dao deriva el titular de la nota del contenido, igual que la API', async () => {
  // Contrato compartido (AGENTS.md §3b): una nota creada sólo con contenido se
  // titula con su primera línea no vacía. Antes el navegador guardaba el
  // marcador de posición mientras la API derivaba el titular, así que la MISMA
  // nota tenía dos nombres según por dónde se hubiera creado.
  await dbBridge.init();

  await dao.addNote({ content: '  Primera línea real\n\nResto del texto.' });
  try {
    const note = (await dao.getNotes()).find(n => n.title === 'Primera línea real');
    assert.ok(note, 'la nota debe existir');
    assert.strictEqual(note.title, 'Primera línea real', 'el titular sale de la primera línea no vacía');

    // Y un título en blanco en el PATCH no deja la nota sin titular: se deriva
    // del contenido nuevo, que es el que el llamador acaba de escribir.
    await dao.updateNote(note.id, { title: '   ', content: 'Otra primera línea\nresto' });
    let reread = await dao.getNoteById(note.id);
    assert.ok(reread);
    assert.strictEqual(reread.title, 'Otra primera línea');
    assert.strictEqual(reread.content, 'Otra primera línea\nresto');

    // Sin contenido con el que derivar, el titular almacenado no se toca: es
    // lo mismo que la API responde con 422 en vez de guardar `title = ''`.
    await dao.updateNote(note.id, { title: '  ' });
    reread = await dao.getNoteById(note.id);
    assert.ok(reread);
    assert.strictEqual(reread.title, 'Otra primera línea');
    assert.strictEqual(reread.content, 'Otra primera línea\nresto');
  } finally {
    const leftover = (await dao.getNotes()).find(n => n.title === 'Otra primera línea');
    if (leftover) await dao.deleteNote(leftover.id);
  }
});
