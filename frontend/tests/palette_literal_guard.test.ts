// Guardarraíl estructural: ningún literal de paleta de Tailwind en el código.
//
// La regla (AGENTS.md, «Estilos y tema») es que los colores salen de los
// tokens semánticos CSS (--c-canvas, --c-ink, --c-accent, …) definidos en
// src/index.css, nunca de clases de paleta literales (slate-*, purple-*,
// indigo-*, …). Hasta ahora solo unos pocos ficheros estaban cubiertos por
// tests concretos (p. ej. el editor de oclusión en p2-standards-debt.test.ts)
// y el resto era solo disciplina; este test escanea TODO src/ y lo convierte
// en enforcement global.
//
// Ojo con el patrón: exige dígito tras el guion (`slate-\d`) para no cazar
// `translate-x-`/`translate-y-`, que contienen la subcadena «slate-».
//
// Excepciones: ninguna hoy. Si un fichero necesita un literal de paleta por
// una razón real (p. ej. un canvas que no puede leer variables CSS), se añade
// aquí una entrada explícita por fichero — nunca se amplía el patrón.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extname, join, relative } from 'node:path';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

const PALETTE =
  /\b(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d/;

/** Ficheros exentos, por ruta relativa a src/. Vacío a propósito. */
const ALLOWLIST: ReadonlySet<string> = new Set<string>([]);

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

test('palette guard: no Tailwind palette literals anywhere in src/', () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const key = relative(SRC, file).split('\\').join('/');
    if (ALLOWLIST.has(key)) continue;
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        if (PALETTE.test(line)) {
          offenders.push(`${key}:${index + 1}: ${line.trim()}`);
        }
      });
  }
  assert.deepEqual(
    offenders,
    [],
    `Los colores salen de los tokens semánticos de src/index.css, no de clases de paleta:\n${offenders.join('\n')}`
  );
});

// Segunda red, solo para la capa del sistema de diseño (src/components/ui/):
// el patrón de paleta exige nombre+shade (`slate-500`, …) y deja pasar los
// literales `black`/`white`, que es exactamente lo que traen los componentes
// copiados de shadcn (el velo del Dialog nació como `bg-black/50`). En ui/
// no hay contextos de medios que justifiquen un literal: todo color es un
// token de la casa. Fuera de ui/ el negro sobrevive en superficies de medios
// deliberadas (el escenario del reproductor de vídeo, las teclas sobre
// rellenos oscuros), que juzgarán sus propias pasadas de migración.
const UI_DIR = join(SRC, 'components', 'ui');

const BLACK_WHITE_UTILITY =
  /\b(?:bg|text|border|ring|fill|stroke|from|via|to|shadow|outline|decoration|divide|placeholder|caret|accent)-(?:black|white)\b/;

test('palette guard: no black/white utility literals in the design-system layer (src/components/ui/)', () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(UI_DIR)) {
    const key = relative(SRC, file).split('\\').join('/');
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        if (BLACK_WHITE_UTILITY.test(line)) {
          offenders.push(`${key}:${index + 1}: ${line.trim()}`);
        }
      });
  }
  assert.deepEqual(
    offenders,
    [],
    `La capa ui/ se tiñe solo con tokens semánticos, nunca con literales black/white:\n${offenders.join('\n')}`
  );
});
