#!/usr/bin/env node
/**
 * Guardarraíl de formato con trinquete (ratchet), el mismo patrón que el
 * guardián de literales i18n: el repo heredado NO está formateado con
 * Prettier (el estilo dominante es manual: firmas partidas a mano que
 * ningún printWidth reproduce), y un pase masivo sobre ~300 ficheros no es
 * aceptable como deuda de una sola PR. En su lugar:
 *
 *   - La config (.prettierrc.json) refleja lo mecanizable del estilo
 *     dominante: singleQuote, trailingComma "none", printWidth 120.
 *   - `scripts/format-baseline.json` enumera la deuda actual: los ficheros
 *     que hoy no conforman. Solo puede ENCOGER.
 *   - Este check falla si un fichero fuera de la baseline no conforma
 *     (deuda nueva) o si un fichero de la baseline ya conforma o ha
 *     desaparecido (hay que sacarlo de la baseline).
 *
 * Todo fichero nuevo nace formateado: `npm run format` aplica Prettier
 * sobre el mismo ámbito que este check vigila.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(FRONTEND, 'scripts', 'format-baseline.json');

export const FORMAT_GLOBS = [
  'src/**/*.{ts,tsx,css}',
  'tests/**/*.ts',
  'scripts/**/*.{mjs,ts}',
  'vite.config.ts',
  'tailwind.config.js',
  'capacitor.config.ts',
  'tsconfig.json',
  'package.json',
  '.prettierrc.json',
  '.oxlintrc.json'
];

const run = spawnSync('npx', ['prettier', '--list-different', ...FORMAT_GLOBS], {
  cwd: FRONTEND,
  encoding: 'utf8',
  shell: process.platform === 'win32'
});
if (run.error || run.status === null) {
  console.error(`✗ No se pudo ejecutar prettier (${run.error?.message ?? 'sin estado de salida'}).`);
  process.exit(1);
}
// --list-different exits 0 even when files differ; the list is the signal.
const differing = new Set(
  (run.stdout ?? '')
    .split('\n')
    .map((line) => line.trim().split('\\').join('/'))
    .filter(Boolean)
);

const baseline = new Set(JSON.parse(readFileSync(BASELINE_PATH, 'utf8')));
const failures = [];

for (const file of differing) {
  if (!baseline.has(file)) {
    failures.push(`deuda nueva: ${file} no conforma y no está en la baseline (formatea: npm run format)`);
  }
}
for (const file of baseline) {
  if (!existsSync(join(FRONTEND, file))) {
    failures.push(`baseline obsoleta: ${file} ya no existe (sácalo de scripts/format-baseline.json)`);
  } else if (!differing.has(file)) {
    failures.push(`baseline obsoleta: ${file} ya conforma (sácalo de scripts/format-baseline.json)`);
  }
}

if (failures.length > 0) {
  console.error(`✗ Formato (trinquete): ${failures.length} problema(s)`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  `✓ Formato: sin deuda nueva; baseline de deuda heredada en ${baseline.size} ficheros (solo puede encoger).`
);
