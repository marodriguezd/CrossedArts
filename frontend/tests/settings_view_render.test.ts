/**
 * Punto 12 (menores), bloque TESTS DE RENDER — SettingsView.
 *
 * LÍMITE ESTRUCTURAL (verificado, no supuesto): `SettingsView.tsx` es un
 * `.tsx` y el runner (`node --test --experimental-strip-types`) no puede
 * importarlo: `import '../src/pages/SettingsView.tsx'` aborta el fichero con
 * `TypeError [ERR_UNKNOWN_FILE_EXTENSION]: Unknown file extension ".tsx"`.
 * Lo mismo les pasa a sus secciones (`DatabaseSection`, `AppearanceSection`,
 * `VoiceSection`, `LLMConfigSection`, `SemanticIndexSection`: todas `.tsx`).
 * El test 12.9.11 fija este límite como tripwire: si el runner gana soporte
 * JSX, ese test falla y estos tests pueden subir a `renderToStaticMarkup`
 * real de la vista.
 *
 * Lo que este fichero SÍ cubre, sin forzar lo inverificable:
 *  - el único render estático real alcanzable en el árbol de SettingsView:
 *    `SectionHeading` (`.ts`, `ui/primitives.ts`), con el título y la
 *    descripción de la página resueltos del diccionario;
 *  - la lógica pura que gobierna la vista previa de fusión (punto 7): el
 *    cálculo de `replaceClearsTables` —qué tablas vaciaría un reemplazo
 *    total— y su transporte por `toMergePreview` hasta `DatabaseSection`;
 *  - la condición de render del aviso de reemplazo total: solo en modo
 *    `replace` y solo cuando hay tablas que vaciar;
 *  - que toda clave `t('…')` que SettingsView y sus secciones usan existe,
 *    no vacía, en los seis idiomas (punto 9: el banner/estado traducido no
 *    puede mostrar un literal fuera de diccionario por una clave ausente).
 *
 * Lo que queda SIN cubrir y por qué (no se fuerza):
 *  - el HTML renderizado de `SettingsView` y sus secciones: imposible sin
 *    JSX en el runner (ver 12.9.11);
 *  - interacción y efectos (File System Access, `showDirectoryPicker`,
 *    lectura de ficheros, `localStorage`, suscripciones a los motores
 *    locales): `renderToStaticMarkup` no ejecuta efectos y no hay jsdom;
 *  - el flujo completo subir-fichero → vista previa → ejecutar: depende de
 *    `File`/`file.text()` y de descargas, no simulables en render estático.
 *
 * NOTA (deriva de documentación, no de comportamiento): `MergePreview`
 * documenta `replaceClearsTables` como «Empty for the additive modes», pero
 * `toMergePreview` lo transporta tal cual se le pasa y `SettingsView` lo
 * calcula siempre, en los tres modos. El aviso no se muestra en los modos
 * aditivos porque `DatabaseSection` lo condiciona a `mode === 'replace'`
 * (test 12.9.16), así que el usuario no ve nada incorrecto; solo el
 * comentario de la interfaz promete más de lo que el código hace.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { SectionHeading } from '../src/components/ui/primitives.ts';
import { getDatabaseTables } from '../src/db/exportImport.ts';
import {
  planMergeBackup,
  toMergePreview,
  type MergeBackupData
} from '../src/services/mergeImport.ts';
import { en } from '../src/i18n/locales/en.ts';
import { es } from '../src/i18n/locales/es.ts';
import { de } from '../src/i18n/locales/de.ts';
import { fr } from '../src/i18n/locales/fr.ts';
import { it } from '../src/i18n/locales/it.ts';
import { zh } from '../src/i18n/locales/zh.ts';

const LOCALES: Array<[string, Record<string, string>]> = [
  ['en', en as Record<string, string>],
  ['es', es as Record<string, string>],
  ['de', de as Record<string, string>],
  ['fr', fr as Record<string, string>],
  ['it', it as Record<string, string>],
  ['zh', zh as Record<string, string>]
];

const settingsSource = readFileSync(new URL('../src/pages/SettingsView.tsx', import.meta.url), 'utf8');
const databaseSectionSource = readFileSync(new URL('../src/components/settings/DatabaseSection.tsx', import.meta.url), 'utf8');
const SETTINGS_SECTIONS = [
  'AppearanceSection.tsx',
  'VoiceSection.tsx',
  'DatabaseSection.tsx',
  'LLMConfigSection.tsx',
  'SemanticIndexSection.tsx'
];

/** Claves `t('…')` literales que un fichero usa, extraídas de su fuente. El
 * lookbehind evita el falso positivo de `handleSelect('light')`, que
 * contiene la subcadena `t('light')` sin ser una llamada a `t`. */
function literalKeys(source: string): string[] {
  return [...source.matchAll(/(?<![A-Za-z0-9_$])t\('([^']+)'/g)].map(m => m[1]);
}

/**
 * Réplica exacta del cálculo de `SettingsView` (useMemo de `mergePreview`):
 * un reemplazo es TOTAL (punto 7), así que nombra las tablas que el respaldo
 * no trae pero que hoy tienen filas. Una tabla vacía nunca alarma.
 */
function computeReplaceClearsTables(
  parsed: Record<string, unknown>,
  localDump: Record<string, unknown[] | undefined>
): string[] {
  return getDatabaseTables().filter(
    (table) =>
      !Array.isArray(parsed[table]) &&
      (localDump[table]?.length ?? 0) > 0
  );
}

/* -------------------------------------------------------------------------- */
/* 12.9.11 Límite del runner: .tsx no importable                              */
/* -------------------------------------------------------------------------- */

test('12.9.11 SettingsView.tsx no se puede importar en el runner (tripwire .tsx)', async () => {
  // Especificador construido en runtime para que el tipado no intente
  // resolver el módulo: lo que se comprueba es el comportamiento del runner.
  const spec = `../src/pages/SettingsView${'.tsx'}`;
  await assert.rejects(
    import(spec),
    (err: unknown) =>
      err instanceof TypeError &&
      /Unknown file extension "\.tsx"/.test((err as Error).message),
    'el runner debe rechazar .tsx con ERR_UNKNOWN_FILE_EXTENSION; si deja de hacerlo, estos tests pueden subir a render real'
  );
});

/* -------------------------------------------------------------------------- */
/* 12.9.12 Render real: SectionHeading de la página de ajustes               */
/* -------------------------------------------------------------------------- */

test('12.9.12 El encabezado de Ajustes se renderiza con título y descripción del diccionario', () => {
  // SettingsView encabeza la página con t('settings.page.title') y
  // t('settings.page.desc'); SectionHeading es la primitiva .ts que los
  // muestra con el id al que apunta aria-labelledby.
  const title = (es as Record<string, string>)['settings.page.title'];
  const desc = (es as Record<string, string>)['settings.page.desc'];
  assert.ok(title && title.trim().length > 0, 'la clave settings.page.title debe existir');
  assert.ok(desc && desc.trim().length > 0, 'la clave settings.page.desc debe existir');
  const html = renderToStaticMarkup(
    createElement(SectionHeading, { title, description: desc, id: 'settings-heading' })
  );
  assert.match(html, /<h2 id="settings-heading"[^>]*>/);
  assert.ok(html.includes(title), 'el título debe aparecer en el HTML');
  assert.ok(html.includes(desc), 'la descripción debe aparecer en el HTML');
  // Y en los seis idiomas el título no es la clave repetida.
  for (const [code, table] of LOCALES) {
    assert.ok(table['settings.page.title'] && table['settings.page.title'] !== 'settings.page.title', `${code}:settings.page.title`);
  }
});

/* -------------------------------------------------------------------------- */
/* 12.9.13 Las cinco secciones y el guardado                                  */
/* -------------------------------------------------------------------------- */

test('12.9.13 SettingsView monta base de datos, apariencia, voz, IA e índice semántico', () => {
  for (const section of ['DatabaseSection', 'AppearanceSection', 'VoiceSection', 'LLMConfigSection', 'SemanticIndexSection']) {
    assert.ok(
      new RegExp(`<${section}[\\s>]`).test(settingsSource),
      `SettingsView debe montar <${section}`
    );
  }
  assert.ok(
    /\{t\('settings\.saveButton'\)\}/.test(settingsSource),
    'el botón de guardar debe usar la clave settings.saveButton'
  );
  assert.ok(
    /mergePreview=\{mergePreview\}/.test(settingsSource),
    'la vista previa de fusión debe llegar a DatabaseSection'
  );
});

/* -------------------------------------------------------------------------- */
/* 12.9.14–12.9.15 Aviso de reemplazo total: qué tablas se vaciarían          */
/* -------------------------------------------------------------------------- */

test('12.9.14 El reemplazo total nombra solo las tablas con filas que el respaldo no trae', () => {
  const localDump: Record<string, unknown[]> = {
    learning_resource: [{ id: 'r1' }],
    course: [],
    note: [{ id: 'n1' }, { id: 'n2' }],
    flashcard: [{ id: 'f1' }]
  };
  // El respaldo trae curso y tarjetas, pero no recursos ni notas.
  const parsed: Record<string, unknown> = {
    course: [{ id: 'c1' }],
    flashcard: [{ id: 'f1' }]
  };
  assert.deepEqual(
    computeReplaceClearsTables(parsed, localDump),
    ['learning_resource', 'note'],
    'se vaciarían recursos y notas; curso está en el respaldo y no se lista'
  );

  // Una tabla ausente del respaldo pero vacía en local no alarma.
  const emptyLocal: Record<string, unknown[]> = { note: [], flashcard: [{ id: 'f1' }] };
  assert.deepEqual(
    computeReplaceClearsTables({ flashcard: [{ id: 'f1' }] }, emptyLocal),
    [],
    'una tabla vacía en local nunca se anuncia como vaciada'
  );

  // Un respaldo completo no vacía nada.
  const fullParsed: Record<string, unknown> = {};
  const fullLocal: Record<string, unknown[]> = {};
  for (const table of getDatabaseTables()) {
    fullParsed[table] = [{ id: 'x' }];
    fullLocal[table] = [{ id: 'x' }];
  }
  assert.deepEqual(computeReplaceClearsTables(fullParsed, fullLocal), []);

  // Un respaldo vacío lo vacía todo lo que tenga filas.
  assert.deepEqual(
    computeReplaceClearsTables({}, localDump).sort(),
    ['flashcard', 'learning_resource', 'note'].sort()
  );
});

test('12.9.15 La vista previa transporta la lista de tablas a vaciar hasta el aviso', () => {
  // Plan real (puro) sobre un respaldo mínimo: una tarjeta nueva.
  const incoming: MergeBackupData = { flashcard: [{ id: 'f-nueva', resource_id: null }] };
  const local: MergeBackupData = { flashcard: [{ id: 'f-vieja', resource_id: null }] };
  // SettingsView planifica en 'add-only' cuando el modo elegido es 'replace'.
  const plan = planMergeBackup(incoming, local, { mode: 'add-only' });
  assert.equal(plan.totalNew, 1, 'la tarjeta nueva debe planificarse');

  const preview = toMergePreview(plan, 'respaldo.json', 'replace', ['note', 'learning_resource']);
  assert.equal(preview.mode, 'replace');
  assert.deepEqual(preview.replaceClearsTables, ['note', 'learning_resource']);
  assert.equal(preview.fileName, 'respaldo.json');

  // Sin tablas que vaciar, la lista viaja vacía y no hay aviso que mostrar.
  const empty = toMergePreview(plan, 'respaldo.json', 'replace', []);
  assert.deepEqual(empty.replaceClearsTables, []);
});

test('12.9.16 El aviso de reemplazo solo aparece en modo reemplazo y con tablas que vaciar', () => {
  // DatabaseSection condiciona el aviso; no hay render real del .tsx, así
  // que se fija el contrato en la fuente (patrón del repo para .tsx).
  assert.ok(
    /\{mergePreview\.mode === 'replace' && mergePreview\.replaceClearsTables\.length > 0 && \(/.test(databaseSectionSource),
    'el aviso debe exigar modo replace Y lista no vacía'
  );
  assert.ok(
    /role="alert"[\s\S]*?\{t\('merge\.replaceClearsTables', \{ tables: mergePreview\.replaceClearsTables\.join\(', '\) \}\)\}/.test(databaseSectionSource),
    'el aviso debe anunciarse con role="alert" y resolverse por clave, no por literal'
  );
  // El texto en español nombra el vaciado, no un genérico.
  const text = (es as Record<string, string>)['merge.replaceClearsTables'];
  assert.ok(text.includes('{tables}'), 'el aviso debe interpolar la lista de tablas');
  assert.match(text, /vaciarán/i, 'el aviso debe decir que las tablas se vaciarán');
  for (const [code, table] of LOCALES) {
    assert.ok(table['merge.replaceClearsTables']?.includes('{tables}'), `${code}:merge.replaceClearsTables debe interpolar {tables}`);
    assert.ok(table['merge.replaceCleared']?.includes('{tables}'), `${code}:merge.replaceCleared debe interpolar {tables}`);
  }
});

/* -------------------------------------------------------------------------- */
/* 12.9.17 Toda la copia de Ajustes vive en diccionario (punto 9)             */
/* -------------------------------------------------------------------------- */

test('12.9.17 Cada clave que SettingsView y sus secciones usan existe en los seis idiomas', () => {
  const keys = new Set<string>(literalKeys(settingsSource));
  for (const file of SETTINGS_SECTIONS) {
    const source = readFileSync(new URL(`../src/components/settings/${file}`, import.meta.url), 'utf8');
    for (const key of literalKeys(source)) keys.add(key);
  }
  assert.ok(keys.size >= 60, `se esperaban al menos 60 claves, hay ${keys.size}`);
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
  assert.deepEqual(missing, [], `claves usadas en Ajustes que faltan en diccionario: ${missing.join(', ')}`);
  assert.deepEqual(blankOrEcho, [], `claves vacías o que repiten la clave: ${blankOrEcho.join(', ')}`);
});

/* -------------------------------------------------------------------------- */
/* 12.9.18 Modos de la vista previa y botón de ejecución                      */
/* -------------------------------------------------------------------------- */

test('12.9.18 La vista previa ofrece los tres modos y en reemplazo ejecuta aunque no haya nada nuevo', () => {
  for (const key of [
    'merge.modeAddOnly', 'merge.modeAddOnlyDesc',
    'merge.modeMerge', 'merge.modeMergeDesc',
    'merge.modeReplace', 'merge.modeReplaceDesc',
    'merge.modeLabel', 'merge.confirm', 'merge.cancel'
  ]) {
    for (const [code, table] of LOCALES) {
      assert.ok(table[key] && table[key].trim().length > 0, `${code}:${key} debe existir y no estar vacío`);
    }
  }
  assert.ok(
    /\{ mode: 'add-only', label: t\('merge\.modeAddOnly'\)[\s\S]*?\{ mode: 'merge', label: t\('merge\.modeMerge'\)[\s\S]*?\{ mode: 'replace', label: t\('merge\.modeReplace'\)/.test(databaseSectionSource),
    'los tres modos deben ofrecerse como radios con su clave'
  );
  // En reemplazo el botón no se deshabilita por falta de novedades: el
  // reemplazo siempre hace algo (vaciar y restaurar).
  assert.ok(
    /disabled=\{[\s\S]*?mergePreview\.mode !== 'replace'[\s\S]*?\}/.test(databaseSectionSource),
    'el botón de ejecutar debe quedar habilitado en modo replace aunque totalNew sea 0'
  );
});
