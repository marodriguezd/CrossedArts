#!/usr/bin/env node
/**
 * EL GUANTELETE — el único comando que lo verifica todo, idéntico en local
 * y en CI (.github/workflows/ci.yml, job «Frontend checks»).
 *
 *   cd frontend && npm run gauntlet
 *
 * Ejecuta los pasos EN ORDEN y se detiene en el primer fallo:
 *   1. format     Prettier --check (config en .prettierrc.json)
 *   2. lint       oxlint con avisos como errores (--deny-warnings;
 *                 config calibrada en .oxlintrc.json — ESLint no puede
 *                 entrar hoy: typescript-eslint admite TS <6.1 y el
 *                 proyecto usa TypeScript 7)
 *   3. typecheck  tsc --noEmit (strict)
 *   4. test       suite completa (node --test, incluye los guardarraíles)
 *   5. versions   una sola versión e identidad en todos sus hogares
 *                 (scripts/check-versions.mjs)
 *   6. rustfmt    cargo fmt --check (frontend/src-tauri)
 *   7. clippy     cargo clippy -- -D warnings (frontend/src-tauri)
 *   8. rusttest   cargo test (frontend/src-tauri; los 13 tests del hub —
 *                 su enforcement citado en el manual no tenía job de CI)
 *
 * Por partes: `npm run gauntlet -- lint test` ejecuta solo esos pasos
 * (en el orden canónico). Cada paso es además un script npm propio
 * (format:check, lint, typecheck, test, check:versions) salvo los de
 * Rust, que son los comandos cargo literales.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_TAURI = join(FRONTEND, 'src-tauri');
const IS_WINDOWS = process.platform === 'win32';

const STEPS = [
  { id: 'format', label: 'Formato (prettier --check)', cmd: 'npm', args: ['run', 'format:check'], cwd: FRONTEND },
  { id: 'lint', label: 'Lint (oxlint, avisos = errores)', cmd: 'npm', args: ['run', 'lint'], cwd: FRONTEND },
  { id: 'typecheck', label: 'Tipos (tsc --noEmit, strict)', cmd: 'npm', args: ['run', 'typecheck'], cwd: FRONTEND },
  { id: 'test', label: 'Suite completa (node --test)', cmd: 'npm', args: ['test'], cwd: FRONTEND },
  {
    id: 'versions',
    label: 'Versión e identidad (check-versions)',
    cmd: 'npm',
    args: ['run', 'check:versions'],
    cwd: FRONTEND
  },
  { id: 'rustfmt', label: 'Rust formato (cargo fmt --check)', cmd: 'cargo', args: ['fmt', '--check'], cwd: SRC_TAURI },
  {
    id: 'clippy',
    label: 'Rust lint (cargo clippy -D warnings)',
    cmd: 'cargo',
    args: ['clippy', '--', '-D', 'warnings'],
    cwd: SRC_TAURI
  },
  { id: 'rusttest', label: 'Rust tests (cargo test)', cmd: 'cargo', args: ['test'], cwd: SRC_TAURI }
];

const wanted = process.argv.slice(2);
const known = new Set(STEPS.map((s) => s.id));
for (const id of wanted) {
  if (!known.has(id)) {
    console.error(`Paso desconocido: ${id}. Pasos válidos: ${[...known].join(', ')}`);
    process.exit(2);
  }
}
const selected = wanted.length > 0 ? STEPS.filter((s) => wanted.includes(s.id)) : STEPS;

for (const step of selected) {
  console.log(`\n=== GUANTELETE [${step.id}] ${step.label} ===`);
  const result = spawnSync(step.cmd, step.args, {
    cwd: step.cwd,
    stdio: 'inherit',
    shell: IS_WINDOWS
  });
  if (result.error) {
    console.error(
      `\n✗ GUANTELETE FALLA en [${step.id}]: no se pudo ejecutar ${step.cmd} (${result.error.message}).` +
        (step.cmd === 'cargo'
          ? '\n  ¿Está Rust instalado y en el PATH? Los pasos del frontend pueden correr por separado: npm run gauntlet -- format lint typecheck test versions'
          : '')
    );
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`\n✗ GUANTELETE FALLA en [${step.id}] ${step.label} (exit ${result.status}).`);
    process.exit(result.status ?? 1);
  }
}

console.log(`\n✓ GUANTELETE SUPERADO (${selected.map((s) => s.id).join(' → ')})`);
