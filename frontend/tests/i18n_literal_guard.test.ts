/**
 * Guardia de la i18n: el copy en español no puede crecer fuera de los diccionarios.
 *
 * Contexto medido: la app soporta seis idiomas (en/es/de/fr/it/zh) y su catálogo
 * tiene ~950 claves. El copy de vista, los mensajes de error, las etiquetas de
 * presentación, los atributos ARIA y los placeholders viven en
 * `src/i18n/locales/*` y se resuelven con `translateKey`/`useLanguage`.
 *
 * Fija el máximo POR FICHERO, así que:
 *
 *   - un fichero nuevo no puede empezar con copy en español (máximo 0);
 *   - un fichero existente no puede sumar ni un literal más;
 *   - al migrar copy, BAJA su número en `SPANISH_LITERAL_BUDGET`. Nunca sube.
 *
 * `SPANISH_LITERAL_BUDGET` sólo conserva las entradas que NO son copy: un signo
 * de puntuación que el tokenizador necesita y dos identificadores de dominio que
 * se persisten tal cual. Todo lo demás está en cero, y un fichero ausente del
 * mapa también vale cero.
 *
 * Es una guardia de estructura (lee el fuente y nombra fichero y línea), no un
 * contador de menciones. El primer detector es un proxy que detecta literales
 * entre comillas con caracteres acentuados; el segundo detector (P9, más
 * abajo) cubre su punto ciego: texto JSX suelto y español sin tildes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extname, join, relative } from 'node:path';

import { en } from '../src/i18n/locales/en.ts';
import { es } from '../src/i18n/locales/es.ts';
import { de } from '../src/i18n/locales/de.ts';
import { fr } from '../src/i18n/locales/fr.ts';
import { it } from '../src/i18n/locales/it.ts';
import { zh } from '../src/i18n/locales/zh.ts';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const SOURCE_ROOTS = ['components', 'pages', 'services'].map((dir) => join(SRC, dir));

/** Un literal con caracteres exclusivamente españoles no puede ser otra cosa. */
const SPANISH_LITERAL = /["'][^"']*[áéíóúñ¿¡][^"']*["']/;

/**
 * Máximo actual por fichero. SÓLO BAJA: al migrar copy a `translateKey`, baja su
 * número aquí en el mismo cambio.
 */
const SPANISH_LITERAL_BUDGET: Record<string, number> = {
  // Un solo «¡» en la lista de separadores de palabra: es un signo que el
  // tokenizador de la paleta necesita, no texto de interfaz.
  'services/commandPalette.ts': 1,
};

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      found.push(...sourceFiles(path));
      continue;
    }
    if (['.ts', '.tsx'].includes(extname(path))) found.push(path);
  }
  return found;
}

function isComment(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed.startsWith('//') ||
    trimmed.startsWith('*') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('{/*')
  );
}

/** Spanish literals per source file, with the line that proves it. */
function measure(): { counts: Map<string, number>; firstOffender: Map<string, string> } {
  const counts = new Map<string, number>();
  const firstOffender = new Map<string, string>();

  for (const root of SOURCE_ROOTS) {
    for (const file of sourceFiles(root)) {
      const key = relative(SRC, file).split('\\').join('/');
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          if (isComment(line)) return;
          if (!SPANISH_LITERAL.test(line)) return;
          counts.set(key, (counts.get(key) ?? 0) + 1);
          if (!firstOffender.has(key)) {
            firstOffender.set(key, `${key}:${index + 1}: ${line.trim()}`);
          }
        });
    }
  }

  return { counts, firstOffender };
}

/**
 * Segundo detector (P9): texto JSX suelto y literales entre comillas con
 * español SIN tildes, el punto ciego del primer detector.
 *
 * Es un proxy por palabras, no un parser: una línea cuenta como máximo un
 * hallazgo (el literal manda sobre el JSX de la misma línea).
 *
 *   - Texto JSX: se quitan literales, expresiones `{...}` y etiquetas y se
 *     busca una palabra funcional española (de, la, el, en, con, para…).
 *     Las letras sueltas no cuentan: `(e) =>` o `a.x` no son español.
 *   - Literal entre comillas: cuenta si trae una palabra distintiva
 *     (descargar, restaurar, guardar, modelo…) o dos funcionales. Un valor
 *     de enum de una sola palabra (`'error'`, `'ready'`) no es copy.
 *
 * Exclusiones deliberadas (documentadas, no olvidos):
 *   - listas de clases Tailwind, etiquetas de idioma (`'es-ES'`) e
 *     identificadores de dominio (`'curso'`, `'recurso'`);
 *   - líneas `keywords:` de la paleta (dato de búsqueda, no copy renderizado);
 *   - la coincidencia `includes('cancelada')` de SettingsView (match en
 *     runtime contra el texto del motor, no copy de interfaz).
 *
 * Lo que queda fuera: el copy que vive en datos (descripciones de modelos
 * en los registros, mensajes de error de servicios) se cuenta como deuda en
 * el presupuesto, no como falso positivo: migrarlo es trabajo aparte.
 */
const JSX_WORDS = [
  'de', 'la', 'el', 'los', 'las', 'un', 'una', 'unos', 'unas', 'en', 'con',
  'por', 'para', 'que', 'se', 'su', 'sus', 'del', 'al', 'es', 'son', 'no',
  'más', 'pero', 'como', 'este', 'esta', 'esto', 'estos', 'estas', 'cada',
  'todos', 'todas', 'mucho', 'mucha', 'muchos', 'muchas', 'sobre', 'entre',
  'hasta', 'desde', 'cuando', 'donde', 'porque', 'también', 'además',
  'siempre', 'nunca', 'puede', 'pueden', 'tiene', 'tienen', 'hacer', 'está',
  'están', 'tienes', 'quieres', 'debes', 'puedes', 'hay', 'ya', 'sin',
  'ni', 'si', 'qué', 'cómo', 'cuál', 'quién'
];

const LITERAL_DISTINCT = [
  'descargar', 'descargado', 'descargando', 'restaurar', 'restaurado',
  'restaurada', 'vaciar', 'vaciando', 'liberar', 'cancelar',
  'preparar', 'preparando', 'guardar', 'guardado', 'guardada',
  'importar', 'importando', 'exportar', 'exportando', 'buscar', 'selecciona',
  'seleccionar', 'comprueba', 'introduce', 'escribe', 'pulsa', 'cargar',
  'cargando', 'cargado', 'cargada', 'velocidad', 'contraseña', 'respaldos',
  'respaldo', 'almacenamiento', 'persistencia', 'fragmentos', 'caché',
  'modelo', 'modelos', 'datos', 'archivo', 'carpeta', 'cuenta', 'clave',
  'idioma', 'tarjeta', 'tarjetas', 'curso', 'cursos', 'lección', 'recurso',
  'contenido', 'imagen', 'vídeo', 'ajustes', 'inicio',
  'fallo', 'falló', 'fracaso', 'correctamente', 'disponible', 'soporte',
  'seguro', 'segura', 'privado', 'privada', 'navegador',
  'dispositivo', 'memoria', 'mientras', 'durante', 'entonces', 'luego',
  'antes', 'después', 'ahora', 'hoy', 'ayer', 'siempre', 'nunca'
];

const LITERAL_FUNC = [
  'de', 'la', 'el', 'los', 'las', 'un', 'una', 'en', 'con',
  'por', 'para', 'que', 'se', 'su', 'del', 'al', 'es', 'son'
];

const JSX_WORD_SET = new Set(JSX_WORDS);
const LITERAL_DISTINCT_SET = new Set(LITERAL_DISTINCT);
const LITERAL_FUNC_SET = new Set(LITERAL_FUNC);

const QUOTED = /["'][^"']*["']/g;
const CLASS_LIST = /\b(text|bg|border|flex|grid|min-h|rounded|px-|py-|mt-|mb-|gap-|items-|justify-|w-|h-|sm:|md:|lg:|hover:|focus:)-/;
const LOCALE_TAG = /^[a-z]{2,3}(-[A-Z]{2})?$/;
const STRIP_EXPR = /\{[^{}]*\}/g;
const STRIP_TAG = /<[^>]*>/g;

function lineWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((word) => word.length > 0);
}

/**
 * Máximo actual por fichero del segundo detector. SÓLO BAJA: al migrar copy
 * a `translateKey`, baja su número aquí en el mismo cambio. Medido tras la
 * migración P9 de Ajustes (cero hallazgos en Ajustes); el resto es deuda
 * anterior en otras vistas y servicios.
 */
const JSX_LITERAL_BUDGET: Record<string, number> = {
  'components/ai/AIAssistantDrawer.tsx': 16,
  'components/ai/WebGpuDiagnosticGuide.tsx': 38,
  'components/common/CommandPalette.ts': 5,
  'components/common/ConfirmDialog.tsx': 1,
  'components/common/LazyViewBoundary.tsx': 1,
  'components/common/MarkdownViewer.tsx': 1,
  'components/dashboard/MountainProgress.tsx': 2,
  'components/lesson/LessonContentEditor.tsx': 2,
  'components/lesson/LessonFlashcardsSection.tsx': 8,
  'components/lesson/LessonHeader.tsx': 5,
  'components/lesson/LessonNotesAndRelations.tsx': 6,
  'components/lesson/LessonVideoPlayer.tsx': 3,
  'components/lesson/LessonWorkspace.tsx': 13,
  'components/library/BookProgressEditor.tsx': 4,
  'components/library/CatalogFilterBar.tsx': 6,
  'components/library/DocumentImportModal.tsx': 8,
  'components/library/DocumentProvenanceModal.tsx': 3,
  'components/library/UnorganizedResourcesSection.tsx': 4,
  'components/practice/PracticeWorkPanel.tsx': 22,
  'components/review/RatingBar.tsx': 1,
  'components/review/ReviewCard.tsx': 5,
  'components/review/ReviewConfigPanel.tsx': 4,
  'components/study/FlashcardGenerationModal.tsx': 11,
  'components/study/ImageOcclusionEditor.tsx': 16,
  'components/study/ImageOcclusionViewer.tsx': 2,
  'pages/CourseDetail.tsx': 14,
  'pages/Dashboard.tsx': 1,
  'pages/KnowledgeGraph.tsx': 7,
  'pages/Library.tsx': 17,
  'pages/NotesView.tsx': 1,
  'pages/ResourceDetail.tsx': 3,
  'pages/ReviewCenter.tsx': 14,
  'services/commandPalette.ts': 2,
  'services/coursePackage.ts': 5,
  'services/localDate.ts': 2,
  'services/localMediaService.ts': 3,
  'services/mountainPath.ts': 2,
};

/** Texto JSX y literales sin tilde por fichero, con la línea que lo prueba. */
function measureBlindSpot(): { counts: Map<string, number>; firstOffender: Map<string, string> } {
  const counts = new Map<string, number>();
  const firstOffender = new Map<string, string>();

  const hit = (key: string, line: string, index: number) => {
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (!firstOffender.has(key)) {
      firstOffender.set(key, `${key}:${index + 1}: ${line.trim()}`);
    }
  };

  for (const root of SOURCE_ROOTS) {
    for (const file of sourceFiles(root)) {
      const key = relative(SRC, file).split('\\').join('/');
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          if (isComment(line)) return;
          // (b) literal entre comillas con español sin tilde.
          if (!line.includes('keywords:')) {
            for (const match of line.matchAll(QUOTED)) {
              const lit = match[0];
              if (CLASS_LIST.test(lit)) continue;
              const inner = lit.slice(1, -1);
              if (LOCALE_TAG.test(inner)) continue;
              if (inner === 'curso' || inner === 'recurso') continue;
              if (SPANISH_LITERAL.test(lit)) continue;
              const words = lineWords(lit);
              const funcCount = words.filter((word) => LITERAL_FUNC_SET.has(word)).length;
              if (
                words.some((word) => LITERAL_DISTINCT_SET.has(word)) ||
                funcCount >= 2
              ) {
                hit(key, line, index);
                return;
              }
            }
          }
          // (a) texto JSX: quitar literales, expresiones y etiquetas.
          const text = line
            .replace(QUOTED, ' ')
            .replace(STRIP_EXPR, ' ')
            .replace(STRIP_TAG, ' ');
          if (lineWords(text).some((word) => JSX_WORD_SET.has(word))) {
            hit(key, line, index);
          }
        });
    }
  }

  return { counts, firstOffender };
}

test('el texto JSX y los literales sin tilde no crecen en ningún fichero', () => {
  const { counts, firstOffender } = measureBlindSpot();
  const regressions: string[] = [];

  for (const [file, count] of counts) {
    const budget = JSX_LITERAL_BUDGET[file] ?? 0;
    if (count > budget) {
      regressions.push(
        `${file}: ${count} hallazgos (presupuesto ${budget}) — p. ej. ${firstOffender.get(file)}`
      );
    }
  }

  assert.deepEqual(
    regressions,
    [],
    `copy en español fuera de i18n/locales/ (usa translateKey):\n${regressions.join('\n')}`
  );
});

test('el presupuesto JSX total sólo puede bajar', () => {
  const { counts } = measureBlindSpot();
  const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
  const budget = Object.values(JSX_LITERAL_BUDGET).reduce((sum, value) => sum + value, 0);
  assert.ok(
    total <= budget,
    `el copy JSX/sin tilde creció de ${budget} a ${total}: migra el copy a translateKey`
  );
});

test('el copy en español fuera de los diccionarios no crece en ningún fichero', () => {
  const { counts, firstOffender } = measure();
  const regressions: string[] = [];

  for (const [file, count] of counts) {
    const budget = SPANISH_LITERAL_BUDGET[file] ?? 0;
    if (count > budget) {
      regressions.push(
        `${file}: ${count} literales (presupuesto ${budget}) — p. ej. ${firstOffender.get(file)}`
      );
    }
  }

  assert.deepEqual(
    regressions,
    [],
    `copy en español fuera de i18n/locales/ (usa translateKey):\n${regressions.join('\n')}`
  );
});

test('el presupuesto total sólo puede bajar', () => {
  const { counts } = measure();
  const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
  const budget = Object.values(SPANISH_LITERAL_BUDGET).reduce((sum, value) => sum + value, 0);
  assert.ok(
    total <= budget,
    `los literales en español crecieron de ${budget} a ${total}: migra el copy a translateKey`
  );
});

test('los seis diccionarios tienen exactamente las mismas claves', () => {
  const base = Object.keys(en).sort();
  assert.ok(base.length > 700, `el catálogo base debe estar completo (${base.length} claves)`);

  for (const [code, table] of Object.entries({ es, de, fr, it, zh })) {
    assert.deepEqual(
      Object.keys(table).sort(),
      base,
      `el diccionario «${code}» no cubre exactamente las mismas claves que «en»`
    );
  }
});

test('ninguna clave del catálogo base queda vacía', () => {
  const empty = Object.entries(en).filter(([, value]) => value.trim() === '');
  assert.deepEqual(empty, [], 'una clave vacía se rendería como hueco silencioso');
});
