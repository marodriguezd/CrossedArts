/**
 * Punto 12 (menores), bloque TESTS DE RENDER — ReviewCenter.
 *
 * LÍMITE ESTRUCTURAL (verificado, no supuesto): `ReviewCenter.tsx` es un
 * `.tsx` y el runner (`node --test --experimental-strip-types`) no puede
 * importarlo: `import '../src/pages/ReviewCenter.tsx'` aborta el fichero con
 * `TypeError [ERR_UNKNOWN_FILE_EXTENSION]: Unknown file extension ".tsx"`.
 * Lo mismo les pasa a sus subcomponentes (`RatingBar`, `ReviewConfigPanel`,
 * `ReviewSummary`, `PracticeQuestion`: todos `.tsx`). El test 12.9.1 fija
 * este límite como tripwire: si el runner gana soporte JSX, ese test falla
 * y estos tests pueden subir a `renderToStaticMarkup` real del componente.
 *
 * Lo que este fichero SÍ cubre, sin forzar lo inverificable:
 *  - el único render estático real alcanzable en el árbol de ReviewCenter:
 *    `ProgressBar` (`.ts`, `ui/primitives.ts`), la barra que el centro
 *    muestra durante una sesión activa, con su etiqueta resuelta del
 *    diccionario;
 *  - la lógica pura que gobierna el render: el plan mixto round-robin del
 *    punto 12 tal como `prepareItems` lo convierte en lista (`zip` plan +
 *    tarjetas + preguntas), el filtro de origen que alimenta el contador
 *    de pendientes, y el resumen de sesión;
 *  - el contrato de render de los botones 0–5 y del guard de doble
 *    calificación (punto 6): qué claves resuelven, que `ReviewCenter`
 *    pasa `disabled={isGrading}` y que `RatingBar` lo aplica a cada botón;
 *  - que toda clave `t('…')` que ReviewCenter usa existe, no vacía, en los
 *    seis idiomas (el banner/estado traducido no puede mostrar un literal
 *    fuera de diccionario por una clave ausente).
 *
 * Lo que queda SIN cubrir y por qué (no se fuerza):
 *  - el HTML renderizado de `ReviewCenter`/`RatingBar`/`ReviewConfigPanel`:
 *    imposible sin JSX en el runner (ver 12.9.1);
 *  - `isDue` (vencimiento de tarjetas): función privada duplicada en
 *    `ReviewCenter.tsx` y `ReviewConfigPanel.tsx`, no exportada;
 *  - interacción y efectos (`useEffect` de carga DAO, atajos de teclado,
 *    `prepareItems` asíncrono, `handleGrade`): `renderToStaticMarkup` no
 *    ejecuta efectos y no hay jsdom en el repo.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { ProgressBar } from '../src/components/ui/primitives.ts';
import {
  buildMixedStudyPlan,
  filterFlashcardsByOrigin,
  summarizeStudySession,
  type StudyItemKind
} from '../src/services/domainLogic.ts';
import { en } from '../src/i18n/locales/en.ts';
import { es } from '../src/i18n/locales/es.ts';
import { de } from '../src/i18n/locales/de.ts';
import { fr } from '../src/i18n/locales/fr.ts';
import { it } from '../src/i18n/locales/it.ts';
import { zh } from '../src/i18n/locales/zh.ts';
import type { Flashcard } from '../src/types/models.ts';

const LOCALES: Array<[string, Record<string, string>]> = [
  ['en', en as Record<string, string>],
  ['es', es as Record<string, string>],
  ['de', de as Record<string, string>],
  ['fr', fr as Record<string, string>],
  ['it', it as Record<string, string>],
  ['zh', zh as Record<string, string>]
];

const reviewCenterSource = readFileSync(new URL('../src/pages/ReviewCenter.tsx', import.meta.url), 'utf8');
const ratingBarSource = readFileSync(new URL('../src/components/review/RatingBar.tsx', import.meta.url), 'utf8');
const configPanelSource = readFileSync(new URL('../src/components/review/ReviewConfigPanel.tsx', import.meta.url), 'utf8');

/** Claves `t('…')` literales que un fichero usa, extraídas de su fuente. El
 * lookbehind evita falsos positivos como `handleSelect('light')`, que
 * contiene la subcadena `t('light')` sin ser una llamada a `t`. */
function literalKeys(source: string): string[] {
  return [...source.matchAll(/(?<![A-Za-z0-9_$])t\('([^']+)'/g)].map(m => m[1]);
}

/* -------------------------------------------------------------------------- */
/* 12.9.1 Límite del runner: .tsx no importable                               */
/* -------------------------------------------------------------------------- */

test('12.9.1 ReviewCenter.tsx no se puede importar en el runner (tripwire .tsx)', async () => {
  // Especificador construido en runtime para que el tipado no intente
  // resolver el módulo: lo que se comprueba es el comportamiento del runner.
  const spec = `../src/pages/ReviewCenter${'.tsx'}`;
  await assert.rejects(
    import(spec),
    (err: unknown) =>
      err instanceof TypeError &&
      /Unknown file extension "\.tsx"/.test((err as Error).message),
    'el runner debe rechazar .tsx con ERR_UNKNOWN_FILE_EXTENSION; si deja de hacerlo, estos tests pueden subir a render real'
  );
});

/* -------------------------------------------------------------------------- */
/* 12.9.2 Render real: ProgressBar de la sesión activa                        */
/* -------------------------------------------------------------------------- */

test('12.9.2 La barra de progreso de la sesión se renderiza con su etiqueta del diccionario', () => {
  // ReviewCenter la monta como <ProgressBar value={itemIndex + 1}
  // max={items.length} label={t('review.sessionProgress')} />.
  const label = (es as Record<string, string>)['review.sessionProgress'];
  assert.ok(label && label.trim().length > 0, 'la clave review.sessionProgress debe existir');
  const html = renderToStaticMarkup(
    createElement(ProgressBar, { value: 2, max: 5, label })
  );
  assert.match(html, /role="progressbar"/);
  assert.match(html, new RegExp(`aria-label="${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
  assert.match(html, /aria-valuenow="2"/);
  assert.match(html, /aria-valuemax="5"/);
  assert.match(html, /width:40%/);
});

/* -------------------------------------------------------------------------- */
/* 12.9.3–12.9.4 Plan mixto: el zip de prepareItems intercala de verdad      */
/* -------------------------------------------------------------------------- */

type PreparedItem =
  | { kind: 'flashcard'; card: { id: string } }
  | { kind: 'practice'; question: { id: string } };

/**
 * Réplica exacta del bucle de `ReviewCenter.prepareItems`: recorre el plan
 * y consume un cursor por kind. Si el plan fuera por bloques, la lista
 * preparada también lo sería; si el plan intercala, la lista intercala.
 */
function zipPlan(
  dueCards: Array<{ id: string }>,
  questions: Array<{ id: string }>
): PreparedItem[] {
  const plan = buildMixedStudyPlan(dueCards.length, questions.length);
  const built: PreparedItem[] = [];
  let cardCursor = 0;
  let questionCursor = 0;
  for (let i = 0; i < plan.length; i++) {
    if (plan[i] === 'flashcard') {
      built.push({ kind: 'flashcard', card: dueCards[cardCursor++] });
    } else {
      built.push({ kind: 'practice', question: questions[questionCursor++] });
    }
  }
  return built;
}

test('12.9.3 La lista preparada del modo mixto intercala tarjetas y preguntas (zip del plan)', () => {
  const items = zipPlan(
    [{ id: 'c1' }, { id: 'c2' }],
    [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }]
  );
  assert.deepEqual(
    items.map(i => i.kind),
    ['flashcard', 'practice', 'flashcard', 'practice', 'practice'],
    'el orden renderizado es round-robin, no tarjetas primero y preguntas después'
  );
  // El orden interno de cada kind se conserva: la 1ª tarjeta es c1, la 1ª pregunta q1.
  assert.deepEqual(
    items.filter(i => i.kind === 'flashcard').map(i => (i as { card: { id: string } }).card.id),
    ['c1', 'c2']
  );
  assert.deepEqual(
    items.filter(i => i.kind === 'practice').map(i => (i as { question: { id: string } }).question.id),
    ['q1', 'q2', 'q3']
  );

  const items2 = zipPlan(
    [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }],
    [{ id: 'q1' }, { id: 'q2' }]
  );
  assert.deepEqual(
    items2.map(i => i.kind),
    ['flashcard', 'practice', 'flashcard', 'practice', 'flashcard']
  );
});

test('12.9.4 El plan mixto nunca emite bloques mientras queden ítems de ambos kinds', () => {
  // Propiedad, no casos sueltos: mientras ambos kinds tengan resto, el plan
  // alterna estrictamente. Es lo que el usuario ve como "intercalado".
  for (const [cards, questions] of [[1, 5], [5, 1], [4, 7], [7, 4], [3, 3]] as Array<[number, number]>) {
    const plan: StudyItemKind[] = buildMixedStudyPlan(cards, questions);
    let remainingCards = cards;
    let remainingQuestions = questions;
    for (let i = 0; i < plan.length; i++) {
      if (plan[i] === 'flashcard') {
        assert.ok(remainingCards > 0, `plan(${cards},${questions})[${i}]: tarjeta sin resto`);
        remainingCards--;
      } else {
        assert.ok(remainingQuestions > 0, `plan(${cards},${questions})[${i}]: pregunta sin resto`);
        remainingQuestions--;
      }
      if (remainingCards > 0 && remainingQuestions > 0) {
        assert.notEqual(plan[i], plan[i + 1], `plan(${cards},${questions})[${i}..${i + 1}]: dos ${plan[i]} seguidas con resto del otro kind`);
      }
    }
    assert.equal(plan.length, cards + questions);
  }
});

/* -------------------------------------------------------------------------- */
/* 12.9.5 Contador de pendientes: filtro de origen que alimenta dueCount      */
/* -------------------------------------------------------------------------- */

function card(id: string, resource_id: string | null): Flashcard {
  return {
    id,
    resource_id,
    front: `Frente ${id}`,
    back: `Reverso ${id}`,
    repetition_count: 0,
    interval_days: 1,
    ease_factor: 2.5,
    due_date: '2000-01-01 00:00:00'
  } as Flashcard;
}

test('12.9.5 El filtro de origen alimenta el contador de pendientes por kind de recurso', () => {
  const cards = [
    card('c-curso', 'res-curso'),
    card('c-libro', 'res-libro'),
    card('c-suelto', 'res-suelto'),
    card('c-huerfana', null)
  ];
  const kinds = new Map<string, 'course' | 'book' | 'learning_resource'>([
    ['res-curso', 'course'],
    ['res-libro', 'book'],
    ['res-suelto', 'learning_resource']
  ]);

  assert.deepEqual(filterFlashcardsByOrigin(cards, 'all', kinds).map(c => c.id), ['c-curso', 'c-libro', 'c-suelto', 'c-huerfana']);
  assert.deepEqual(filterFlashcardsByOrigin(cards, 'course', kinds).map(c => c.id), ['c-curso']);
  assert.deepEqual(filterFlashcardsByOrigin(cards, 'book', kinds).map(c => c.id), ['c-libro']);
  // 'general' recoge huérfanas (sin recurso) y recursos sueltos sin kind de curso/libro.
  assert.deepEqual(filterFlashcardsByOrigin(cards, 'general', kinds).map(c => c.id), ['c-suelto', 'c-huerfana']);

  // Un recurso desconocido para el mapa no desaparece del filtro general.
  const unknown = [card('c-desconocida', 'res-que-no-existe')];
  assert.deepEqual(filterFlashcardsByOrigin(unknown, 'general', kinds).map(c => c.id), ['c-desconocida']);
  assert.deepEqual(filterFlashcardsByOrigin(unknown, 'course', kinds), []);
});

/* -------------------------------------------------------------------------- */
/* 12.9.6–12.9.7 Botones 0–5 y guard de doble calificación (punto 6)          */
/* -------------------------------------------------------------------------- */

test('12.9.6 Los seis botones de calificación 0–5 resuelven etiqueta y pista del diccionario', () => {
  // RatingBar itera GRADE_OPTIONS (0..5) y cada botón anuncia
  // t('review.gradeAria', { label: t(labelKey), hint: t(hintKey) }).
  assert.ok(
    /GRADE_OPTIONS[\s\S]*?grade: 0[\s\S]*?grade: 5/.test(ratingBarSource),
    'RatingBar debe definir las notas 0 a 5'
  );
  assert.ok(
    /GRADE_OPTIONS\.map\(opt =>/.test(ratingBarSource) &&
      /aria-label=\{t\('review\.gradeAria'/.test(ratingBarSource),
    'cada botón debe anunciar su nota con la clave review.gradeAria'
  );
  for (const grade of [0, 1, 2, 3, 4, 5]) {
    for (const part of ['label', 'hint'] as const) {
      const key = `review.grade.${grade}.${part}`;
      for (const [code, table] of LOCALES) {
        assert.ok(table[key] && table[key].trim().length > 0, `${code}:${key} debe existir y no estar vacío`);
      }
    }
  }
  for (const [code, table] of LOCALES) {
    assert.ok(table['review.gradeAria']?.includes('{label}'), `${code}:review.gradeAria debe interpolar {label}`);
    assert.ok(table['review.gradeAria']?.includes('{hint}'), `${code}:review.gradeAria debe interpolar {hint}`);
  }
  // El es real: 0 es fracaso de memoria, 5 es retención perfecta.
  assert.equal(es['review.grade.0.label'], 'Apagón');
  assert.equal(es['review.grade.5.label'], 'Perfecto');
});

test('12.9.7 Durante la calificación en vuelo los botones 0–5 quedan deshabilitados', () => {
  // El render estático no puede pulsar un botón (no hay jsdom ni efectos),
  // pero el cableado que lo deshabilita es comprobable en la fuente y es
  // exactamente lo que el render recibiría: ReviewCenter pasa el estado y
  // RatingBar lo aplica al atributo disabled de cada botón de nota.
  assert.ok(
    /<RatingBar[\s\S]*?disabled=\{isGrading\}/.test(reviewCenterSource),
    'ReviewCenter debe pasar disabled={isGrading} a RatingBar'
  );
  assert.ok(
    /disabled=\{disabled\}/.test(ratingBarSource),
    'RatingBar debe aplicar disabled a cada botón de calificación'
  );
  assert.ok(
    /gradingRef\.current = true;[\s\S]*?setIsGrading\(true\)/.test(reviewCenterSource),
    'handleGrade debe levantar el guard síncrono y el estado antes del await'
  );
  assert.ok(
    /if \(!currentCard \|\| !state\.sessionId \|\| gradingRef\.current\) return;/.test(reviewCenterSource),
    'una segunda calificación en vuelo debe rechazarse por el guard'
  );
  assert.ok(
    /finally \{[\s\S]*?gradingRef\.current = false;[\s\S]*?setIsGrading\(false\);/.test(reviewCenterSource),
    'al resolver, el guard y el estado deben bajar para rehabilitar los botones'
  );
});

/* -------------------------------------------------------------------------- */
/* 12.9.8 Controles de modo y contador                                        */
/* -------------------------------------------------------------------------- */

test('12.9.8 Los tres modos existen, se anuncian con aria-pressed y el de tarjetas lleva el contador', () => {
  assert.ok(
    /flashcards: 'review\.mode\.flashcards',[\s\S]*?practice: 'review\.mode\.practice',[\s\S]*?mixed: 'review\.mode\.mixed'/.test(reviewCenterSource),
    'MODE_KEYS debe cubrir los tres modos'
  );
  assert.ok(
    /aria-pressed=\{active\}/.test(configPanelSource),
    'cada botón de modo debe anunciar si está activo'
  );
  assert.ok(
    /desc: t\('review\.modeDesc\.flashcards', \{ n: dueCount \}\)/.test(configPanelSource),
    'el modo tarjetas debe describirse con el contador de pendientes'
  );
  assert.ok(
    /Origen del mazo \(\{(dueCount)\} pendientes\)/.test(configPanelSource),
    'el filtro de origen debe mostrar el contador de pendientes'
  );
  for (const key of [
    'review.mode.flashcards', 'review.mode.practice', 'review.mode.mixed',
    'review.modeShort.practice', 'review.modeShort.mixed',
    'review.modeDesc.flashcards', 'review.modeDesc.practice', 'review.modeDesc.mixed'
  ]) {
    for (const [code, table] of LOCALES) {
      assert.ok(table[key] && table[key].trim().length > 0, `${code}:${key} debe existir y no estar vacío`);
    }
  }
  // El contador se interpola: con 3 pendientes el texto es "3 pendientes".
  assert.equal(
    (es as Record<string, string>)['review.modeDesc.flashcards'].split('{n}').join('3'),
    '3 pendientes'
  );
});

/* -------------------------------------------------------------------------- */
/* 12.9.9 Toda la copia de ReviewCenter vive en diccionario                   */
/* -------------------------------------------------------------------------- */

test('12.9.9 Cada clave que ReviewCenter usa existe en los seis idiomas', () => {
  const keys = new Set<string>(literalKeys(reviewCenterSource));
  // Claves dinámicas: MODE_KEYS (por modo) y GRADE_OPTIONS (label/hint por nota).
  for (const mode of ['flashcards', 'practice', 'mixed']) keys.add(`review.mode.${mode}`);
  for (const grade of [0, 1, 2, 3, 4, 5]) {
    keys.add(`review.grade.${grade}.label`);
    keys.add(`review.grade.${grade}.hint`);
  }
  assert.ok(keys.size >= 20, `se esperaban al menos 20 claves, hay ${keys.size}`);
  // Se recogen TODOS los fallos antes de afirmar, para que el informe
  // nombre cada clave ausente en vez de solo la primera.
  const missing: string[] = [];
  const blankOrEcho: string[] = [];
  for (const key of keys) {
    for (const [code, table] of LOCALES) {
      if (table[key] === undefined) missing.push(`${code}:${key}`);
      else if (table[key].trim().length === 0 || table[key] === key) blankOrEcho.push(`${code}:${key}`);
    }
  }
  assert.deepEqual(missing, [], `claves usadas en ReviewCenter que faltan en diccionario: ${missing.join(', ')}`);
  assert.deepEqual(blankOrEcho, [], `claves vacías o que repiten la clave: ${blankOrEcho.join(', ')}`);
});

/* -------------------------------------------------------------------------- */
/* 12.9.10 Resumen de sesión (datos del ReviewSummary)                        */
/* -------------------------------------------------------------------------- */

test('12.9.10 El resumen de sesión cuenta tarjetas y preguntas sin mezclarlas', () => {
  // ReviewCenter alimenta ReviewSummary con summarizeStudySession(summary).
  // Las notas SM-2 nunca cuentan como aciertos/fallos: solo las preguntas.
  assert.deepEqual(
    summarizeStudySession({ cards_reviewed: 4, questions_answered: 3, correct_answers: 2, duration_minutes: 12 }),
    { itemsReviewed: 7, flashcards: 4, questions: 3, correct: 2, incorrect: 1, durationMinutes: 12 }
  );
  assert.deepEqual(
    summarizeStudySession({ cards_reviewed: 0, questions_answered: 0, correct_answers: 0, duration_minutes: 0 }),
    { itemsReviewed: 0, flashcards: 0, questions: 0, correct: 0, incorrect: 0, durationMinutes: 0 }
  );
  // Más aciertos que preguntas no inflan el resumen.
  const capped = summarizeStudySession({ cards_reviewed: 0, questions_answered: 2, correct_answers: 9, duration_minutes: 0 });
  assert.equal(capped.correct, 2);
  assert.equal(capped.incorrect, 0);
});
