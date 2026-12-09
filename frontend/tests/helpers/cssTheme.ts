import assert from 'node:assert';
import { readFileSync } from 'node:fs';

export const CSS_SOURCE = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8');

/** Extrae el bloque de declaraciones de un selector concreto. */
export function themeBlock(selector: string): string {
  const start = CSS_SOURCE.indexOf(selector);
  assert.ok(start >= 0, `No se encontró el bloque de tema ${selector}`);
  const open = CSS_SOURCE.indexOf('{', start);
  const close = CSS_SOURCE.indexOf('}', open);
  return CSS_SOURCE.slice(open + 1, close);
}
