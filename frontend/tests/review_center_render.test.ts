import { LOCALES } from './helpers/locales.ts';
import { es } from '../src/i18n/locales/es.ts';
// Punto 12 (menores), bloque TESTS DE RENDER — ReviewCenter.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { SessionProgress } from '../src/components/review/SessionProgress.ts';
import {
  buildMixedStudyPlan,
  filterFlashcardsByOrigin,
  summarizeStudySession,
  type StudyItemKind
} from '../src/services/domainLogic.ts';
import type { Flashcard } from '../src/types/models.ts';

const reviewCenterSource = readFileSync(new URL('../src/pages/ReviewCenter.tsx', import.meta.url), 'utf8');
const ratingBarSource = readFileSync(new URL('../src/components/review/RatingBar.tsx', import.meta.url), 'utf8');
const configPanelSource = readFileSync(
  new URL('../src/components/review/ReviewConfigPanel.tsx', import.meta.url),
  'utf8'
);

// Claves `t('…')` literales que un fichero usa, extraídas de su fuente. El lookbehind evita falsos positivos como `handleSelect('light')`, que contiene la subcadena `t('light')` sin ser una llamada a `t`.
function literalKeys(source: string): string[] {
  return [...source.matchAll(/(?<![A-Za-z0-9_$])t\('([^']+)'/g)].map((m) => m[1]);
}

/* -------------------------------------------------------------------------- */
/* 12.9.1 Límite del runner: .tsx no importable                               */
/* -------------------------------------------------------------------------- */

test('12.9.1 ReviewCenter.tsx no se puede importar en el runner (tripwire .tsx)', async () => {
  // Especificador construido en runtime para que el tipado no intente resolver el módulo: lo que se comprueba es el comportamiento del runner.
  const spec = `../src/pages/ReviewCenter${'.tsx'}`;
  await assert.rejects(
    import(spec),
    (err: unknown) => err instanceof TypeError && /Unknown file extension "\.tsx"/.test((err as Error).message),
    'el runner debe rechazar .tsx con ERR_UNKNOWN_FILE_EXTENSION; si deja de hacerlo, estos tests pueden subir a render real'
  );
});

/* -------------------------------------------------------------------------- */
/* 12.9.2 Render real: barra de progreso de la sesión activa                  */
/* -------------------------------------------------------------------------- */

test('12.9.2 La barra de progreso de la sesión se renderiza con su etiqueta del diccionario', () => {
  // ReviewCenter la monta como <SessionProgress value={itemIndex + 1} max={items.length} label={t('review.sessionProgress')} valueText={sessionCounterText} />:
  // la barra de sesión sobre la raíz Progress de Radix, con el anuncio por CONTEOS que tenía el ProgressBar artesanal.
  assert.ok(
    /<SessionProgress[\s\S]*?value=\{itemIndex \+ 1\}[\s\S]*?max=\{items\.length\}[\s\S]*?label=\{t\('review\.sessionProgress'\)\}[\s\S]*?valueText=\{sessionCounterText\}/.test(
      reviewCenterSource
    ),
    'ReviewCenter debe montar SessionProgress con los conteos de la sesión y el texto del contador'
  );
  // El texto visible y el anunciado salen de la misma constante: no pueden divergir.
  assert.ok(
    /const sessionCounterText = `Ítem \$\{itemIndex \+ 1\} de \$\{items\.length\}`;/.test(reviewCenterSource) &&
      /<span>\{sessionCounterText\}<\/span>/.test(reviewCenterSource),
    'el contador visible y el aria-valuetext deben salir de sessionCounterText'
  );
  const label = (es as Record<string, string>)['review.sessionProgress'];
  assert.ok(label && label.trim().length > 0, 'la clave review.sessionProgress debe existir');
  const html = renderToStaticMarkup(
    createElement(SessionProgress, { value: 2, max: 5, label, valueText: 'Ítem 2 de 5' })
  );
  assert.match(html, /role="progressbar"/);
  assert.match(html, new RegExp(`aria-label="${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
  // El anuncio es por conteos (2 de 5), no el porcentaje por defecto de Radix.
  assert.match(html, /aria-valuenow="2"/);
  assert.match(html, /aria-valuemax="5"/);
  assert.match(html, /aria-valuetext="Ítem 2 de 5"/);
  // El relleno visual es la misma fracción: 2/5 → desplazamiento del 60 %.
  assert.match(html, /translateX\(-60%\)/);
});

/* -------------------------------------------------------------------------- */
/* 12.9.3–12.9.4 Plan mixto: el zip de prepareItems intercala de verdad      */
/* -------------------------------------------------------------------------- */

type PreparedItem = { kind: 'flashcard'; card: { id: string } } | { kind: 'practice'; question: { id: string } };

// Réplica exacta del bucle de `ReviewCenter.prepareItems`: recorre el plan y consume un cursor por kind. Si el plan fuera por bloques, la lista preparada también lo sería; si el plan intercala, la lista intercala.
function zipPlan(dueCards: Array<{ id: string }>, questions: Array<{ id: string }>): PreparedItem[] {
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
  const items = zipPlan([{ id: 'c1' }, { id: 'c2' }], [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }]);
  assert.deepEqual(
    items.map((i) => i.kind),
    ['flashcard', 'practice', 'flashcard', 'practice', 'practice'],
    'el orden renderizado es round-robin, no tarjetas primero y preguntas después'
  );
  // El orden interno de cada kind se conserva: la 1ª tarjeta es c1, la 1ª pregunta q1.
  assert.deepEqual(
    items.filter((i) => i.kind === 'flashcard').map((i) => (i as { card: { id: string } }).card.id),
    ['c1', 'c2']
  );
  assert.deepEqual(
    items.filter((i) => i.kind === 'practice').map((i) => (i as { question: { id: string } }).question.id),
    ['q1', 'q2', 'q3']
  );

  const items2 = zipPlan([{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }], [{ id: 'q1' }, { id: 'q2' }]);
  assert.deepEqual(
    items2.map((i) => i.kind),
    ['flashcard', 'practice', 'flashcard', 'practice', 'flashcard']
  );
});

test('12.9.4 El plan mixto nunca emite bloques mientras queden ítems de ambos kinds', () => {
  // Propiedad, no casos sueltos: mientras ambos kinds tengan resto, el plan alterna estrictamente. Es lo que el usuario ve como "intercalado".
  for (const [cards, questions] of [
    [1, 5],
    [5, 1],
    [4, 7],
    [7, 4],
    [3, 3]
  ] as Array<[number, number]>) {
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
        assert.notEqual(
          plan[i],
          plan[i + 1],
          `plan(${cards},${questions})[${i}..${i + 1}]: dos ${plan[i]} seguidas con resto del otro kind`
        );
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

  assert.deepEqual(
    filterFlashcardsByOrigin(cards, 'all', kinds).map((c) => c.id),
    ['c-curso', 'c-libro', 'c-suelto', 'c-huerfana']
  );
  assert.deepEqual(
    filterFlashcardsByOrigin(cards, 'course', kinds).map((c) => c.id),
    ['c-curso']
  );
  assert.deepEqual(
    filterFlashcardsByOrigin(cards, 'book', kinds).map((c) => c.id),
    ['c-libro']
  );
  // 'general' recoge huérfanas (sin recurso) y recursos sueltos sin kind de curso/libro.
  assert.deepEqual(
    filterFlashcardsByOrigin(cards, 'general', kinds).map((c) => c.id),
    ['c-suelto', 'c-huerfana']
  );

  // Un recurso desconocido para el mapa no desaparece del filtro general.
  const unknown = [card('c-desconocida', 'res-que-no-existe')];
  assert.deepEqual(
    filterFlashcardsByOrigin(unknown, 'general', kinds).map((c) => c.id),
    ['c-desconocida']
  );
  assert.deepEqual(filterFlashcardsByOrigin(unknown, 'course', kinds), []);
});

/* -------------------------------------------------------------------------- */
/* 12.9.6–12.9.7 Botones 0–5 y guard de doble calificación (punto 6)          */
/* -------------------------------------------------------------------------- */

test('12.9.6 Los seis botones de calificación 0–5 resuelven etiqueta y pista del diccionario', () => {
  // RatingBar itera GRADE_OPTIONS (0..5) y cada botón anuncia t('review.gradeAria', { label: t(labelKey), hint: t(hintKey) }).
  assert.ok(
    /GRADE_OPTIONS[\s\S]*?grade: 0[\s\S]*?grade: 5/.test(ratingBarSource),
    'RatingBar debe definir las notas 0 a 5'
  );
  assert.ok(
    /GRADE_OPTIONS\.map\(opt =>/.test(ratingBarSource) && /aria-label=\{t\('review\.gradeAria'/.test(ratingBarSource),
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
  // El render estático no puede pulsar un botón (no hay jsdom ni efectos), pero el cableado que lo deshabilita es comprobable en la fuente y es exactamente lo que el render recibiría: ReviewCenter pasa el estado y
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
    /flashcards: 'review\.mode\.flashcards',[\s\S]*?practice: 'review\.mode\.practice',[\s\S]*?mixed: 'review\.mode\.mixed'/.test(
      reviewCenterSource
    ),
    'MODE_KEYS debe cubrir los tres modos'
  );
  assert.ok(
    /<ToggleGroup[\s\S]*?type="single"[\s\S]*?value=\{mode\}/.test(configPanelSource),
    'el selector de modo debe ser un ToggleGroup de selección única ligado al modo'
  );
  assert.ok(
    /<ToggleGroupItem[^>]*value=\{opt\.id\}/.test(configPanelSource),
    'cada modo debe ser un ítem del ToggleGroup (Radix anuncia su aria-pressed en el DOM)'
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
    'review.mode.flashcards',
    'review.mode.practice',
    'review.mode.mixed',
    'review.modeShort.practice',
    'review.modeShort.mixed',
    'review.modeDesc.flashcards',
    'review.modeDesc.practice',
    'review.modeDesc.mixed'
  ]) {
    for (const [code, table] of LOCALES) {
      assert.ok(table[key] && table[key].trim().length > 0, `${code}:${key} debe existir y no estar vacío`);
    }
  }
  // El contador se interpola: con 3 pendientes el texto es "3 pendientes".
  assert.equal((es as Record<string, string>)['review.modeDesc.flashcards'].split('{n}').join('3'), '3 pendientes');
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
  // Se recogen TODOS los fallos antes de afirmar, para que el informe nombre cada clave ausente en vez de solo la primera.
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
  assert.deepEqual(
    summarizeStudySession({ cards_reviewed: 4, questions_answered: 3, correct_answers: 2, duration_minutes: 12 }),
    { itemsReviewed: 7, flashcards: 4, questions: 3, correct: 2, incorrect: 1, durationMinutes: 12 }
  );
  assert.deepEqual(
    summarizeStudySession({ cards_reviewed: 0, questions_answered: 0, correct_answers: 0, duration_minutes: 0 }),
    { itemsReviewed: 0, flashcards: 0, questions: 0, correct: 0, incorrect: 0, durationMinutes: 0 }
  );
  // Más aciertos que preguntas no inflan el resumen.
  const capped = summarizeStudySession({
    cards_reviewed: 0,
    questions_answered: 2,
    correct_answers: 9,
    duration_minutes: 0
  });
  assert.equal(capped.correct, 2);
  assert.equal(capped.incorrect, 0);
});

/* -------------------------------------------------------------------------- */
/* 12.9.11–12.9.13 La barra de sesión acota y proporciona (antes 36.1/36.2/36.4) */
/* -------------------------------------------------------------------------- */
/* Estos casos protegían el mismo contrato sobre el ProgressBar artesanal en
 * accessibility_hardening.test.ts. Se mudaron aquí al jubilarse la primitiva:
 * aquel fichero alberga el único caso con efectos de la suite (36.6, el cajón
 * en jsdom) y cualquier import de Radix en su proceso antes de instalar los
 * globales jsdom deja fijado a falso el canUseDOM de
 * @radix-ui/react-use-layout-effect, anulando los efectos del cajón. Aquí la
 * barra se monta sin efectos (render estático), como en 12.9.2. */

test('12.9.11 La barra de sesión acota aria-valuenow al rango visual (sin ARIA contradictoria)', () => {
  const over = renderToStaticMarkup(
    createElement(SessionProgress, { value: 150, max: 100, label: 'Progreso', valueText: 'Ítem 100 de 100' })
  );
  assert.match(over, /aria-valuenow="100"/, 'Un valor por encima del máximo se acota');
  assert.match(over, /aria-valuemax="100"/);
  assert.match(over, /translateX\(-0%\)/, 'El relleno visible coincide con el valor anunciado');

  const under = renderToStaticMarkup(
    createElement(SessionProgress, { value: -20, max: 100, label: 'Progreso', valueText: 'Ítem 0 de 100' })
  );
  assert.match(under, /aria-valuenow="0"/, 'Un valor negativo se acota a 0');
  assert.match(under, /translateX\(-100%\)/);
});

test('12.9.12 La barra de sesión mantiene la proporción cuando el máximo no es 100', () => {
  const half = renderToStaticMarkup(
    createElement(SessionProgress, { value: 30, max: 60, label: 'Progreso', valueText: 'Ítem 30 de 60' })
  );
  assert.match(half, /aria-valuenow="30"/);
  assert.match(half, /aria-valuemax="60"/);
  assert.match(half, /translateX\(-50%\)/, 'El porcentaje visual deriva del mismo valor acotado');
});

test('12.9.13 La barra de sesión expone nombre y rango completos', () => {
  const html = renderToStaticMarkup(
    createElement(SessionProgress, { value: 5, max: 100, label: 'Avance del curso', valueText: 'Ítem 5 de 100' })
  );
  assert.match(html, /role="progressbar"/);
  assert.match(html, /aria-label="Avance del curso"/);
  assert.match(html, /aria-valuemin="0"/);
  assert.match(html, /aria-valuemax="100"/);
  assert.match(html, /aria-valuenow="5"/);
});
