import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  applyTheme,
  setThemeMode,
  THEME_COLORS,
  type ThemeMode
} from '../src/hooks/useTheme.ts';

/**
 * 12.x — `theme-color` sincronizado con el tema.
 *
 * `applyTheme` (y por tanto `setThemeMode`) debe actualizar el
 * `<meta name="theme-color">` con el color de lienzo del tema activo, para
 * que el cromo del navegador coincida con el fondo de la página. Los valores
 * esperados NO se hardcodean: se derivan de `--c-canvas` en `src/index.css`,
 * así que el test también protege contra la deriva entre el meta y los tokens
 * (la regresión que dejó `#F3EEE3` fijo mientras los tokens pasaron a
 * `#F6F7F9`).
 *
 * El documento se stubbea con un fake mínimo (convención del repo, véase
 * `local_database_lifecycle_recovery.test.ts`): no hay jsdom en el runner.
 */

type RGB = readonly [number, number, number];

const CSS_SOURCE = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');

/** Extrae el bloque de declaraciones de un selector concreto. */
function themeBlock(selector: string): string {
  const start = CSS_SOURCE.indexOf(selector);
  assert.ok(start >= 0, `No se encontró el bloque de tema ${selector}`);
  const open = CSS_SOURCE.indexOf('{', start);
  const close = CSS_SOURCE.indexOf('}', open);
  return CSS_SOURCE.slice(open + 1, close);
}

/** Lee `--c-canvas: R G B;` de un bloque de tema. */
function canvasToken(selector: string): RGB {
  const block = themeBlock(selector);
  const match = /--c-canvas\s*:\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})\s*;/.exec(block);
  assert.ok(match, `Falta el token --c-canvas en ${selector}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function rgbToHex([r, g, b]: RGB): string {
  return (
    '#' +
    [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()
  );
}

const EXPECTED: Record<ThemeMode, string> = {
  light: rgbToHex(canvasToken(':root')),
  dark: rgbToHex(canvasToken("[data-theme='dark']"))
};

interface FakeMeta {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

function makeMeta(): FakeMeta {
  const attrs = new Map<string, string>();
  return {
    getAttribute: (name) => attrs.get(name) ?? null,
    setAttribute: (name, value) => {
      attrs.set(name, value);
    }
  };
}

interface FakeDocument {
  documentElement: { dataset: Record<string, string> };
  querySelector(selector: string): FakeMeta | null;
}

function installDocument(meta: FakeMeta | null): FakeDocument {
  const doc: FakeDocument = {
    documentElement: { dataset: {} },
    querySelector: (selector) =>
      selector === 'meta[name="theme-color"]' ? meta : null
  };
  (globalThis as unknown as { document: FakeDocument }).document = doc;
  return doc;
}

function uninstallDocument(): void {
  delete (globalThis as unknown as { document?: FakeDocument }).document;
  delete (globalThis as unknown as { window?: unknown }).window;
}

test('12.1 theme-color coincide con --c-canvas en ambos temas', () => {
  try {
    for (const mode of ['light', 'dark'] as const) {
      const meta = makeMeta();
      const doc = installDocument(meta);
      applyTheme(mode);
      assert.equal(
        meta.getAttribute('content'),
        EXPECTED[mode],
        `Tema ${mode}: el meta theme-color debe ser ${EXPECTED[mode]} (--c-canvas de index.css), no el crema antiguo`
      );
      assert.equal(
        doc.documentElement.dataset.theme,
        mode,
        `Tema ${mode}: data-theme debe seguir aplicándose`
      );
      assert.equal(
        THEME_COLORS[mode],
        EXPECTED[mode],
        `Tema ${mode}: THEME_COLORS debe reflejar --c-canvas`
      );
    }
  } finally {
    uninstallDocument();
  }
});

test('12.2 setThemeMode actualiza el meta al cambiar de tema', () => {
  (globalThis as unknown as { window: unknown }).window = {
    localStorage: { getItem: () => null, setItem: () => {} }
  };
  try {
    const meta = makeMeta();
    installDocument(meta);
    setThemeMode('dark');
    assert.equal(meta.getAttribute('content'), EXPECTED.dark);
    setThemeMode('light');
    assert.equal(meta.getAttribute('content'), EXPECTED.light);
  } finally {
    uninstallDocument();
  }
});

test('12.3 sin meta en el documento no lanza y data-theme se aplica igual', () => {
  try {
    const doc = installDocument(null);
    assert.doesNotThrow(() => applyTheme('dark'));
    assert.equal(doc.documentElement.dataset.theme, 'dark');
    assert.doesNotThrow(() => applyTheme('light'));
    assert.equal(doc.documentElement.dataset.theme, 'light');
  } finally {
    uninstallDocument();
  }
});

test('12.4 sin document no lanza', () => {
  uninstallDocument();
  assert.doesNotThrow(() => applyTheme('dark'));
  assert.doesNotThrow(() => applyTheme('light'));
});
