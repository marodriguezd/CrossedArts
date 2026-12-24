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
 * Andamiaje previo a los pasos que compilan Rust: si el directorio
 * dist/ no existe (clon limpio; es salida de build gitignoreada), se
 * crea vacío — el build script de Tauri rechaza el recurso declarado
 * en bundle.resources si la ruta «../dist» no existe, y clippy y
 * rusttest morirían antes de compilar nada. Se crea vacío y solo al
 * llegar a esos pasos, nunca antes del paso test: la suite decide si
 * sus tests de artefacto corren mirando dist/index.html y dist/sw.js,
 * y un marcador con ficheros le haría creer que hay un build real. El
 * build de verdad (beforeBuildCommand → npm run build) rellena dist/
 * y sustituye el andamiaje.
 *
 * Por partes: `npm run gauntlet -- lint test` ejecuta solo esos pasos
 * (en el orden canónico). Cada paso es además un script npm propio
 * (format:check, lint, typecheck, test, check:versions) salvo los de
 * Rust, que son los comandos cargo literales.
 *
 * Registro con marcas de tiempo: cada ejecución deja en
 * frontend/gauntlet.log (gitignoreado por *.log) una línea por fase con
 * su hora de inicio, su hora de fin, su duración y su código de salida,
 * más la línea de veredicto. Es solo visibilidad: los pasos, su orden,
 * su salida por consola y el veredicto no cambian. En CI el job sube
 * ese fichero como artefacto siempre, también cuando el guantelete
 * falla, para que ningún proceso largo sea una caja negra.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOG_FILE = join(FRONTEND, 'gauntlet.log');

/** Escribe una línea con marca de tiempo ISO en el registro de la pasada. */
function logLine(text) {
  appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${text}\n`);
}
const SRC_TAURI = join(FRONTEND, 'src-tauri');
const IS_WINDOWS = process.platform === 'win32';

/**
 * Crea el directorio dist/ vacío si falta (ver la nota en la cabecera).
 * Se invoca dentro del bucle, al llegar a cada paso: solo clippy y
 * rusttest ejecutan el build script de Tauri (rustfmt no compila), y
 * para entonces el paso test ya ha corrido sin ver andamiaje alguno.
 */
let distScaffoldDone = false;
function ensureDistScaffold(step) {
  if (distScaffoldDone) return;
  if (step.id !== 'clippy' && step.id !== 'rusttest') return;
  distScaffoldDone = true;
  const distDir = join(FRONTEND, 'dist');
  if (existsSync(distDir)) return;
  mkdirSync(distDir, { recursive: true });
  logLine('andamiaje: frontend/dist creado vacío para el build script de Tauri');
  console.log(
    '· Andamiaje: frontend/dist no existía (clon limpio); creado el directorio vacío' +
      '\n  para que el build script de Tauri acepte el recurso declarado. El build real lo rellena.'
  );
}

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

writeFileSync(LOG_FILE, `[${new Date().toISOString()}] GUANTELETE inicio (${selected.map((s) => s.id).join(' → ')})\n`);
const runStarted = Date.now();

for (const step of selected) {
  ensureDistScaffold(step);
  console.log(`\n=== GUANTELETE [${step.id}] ${step.label} ===`);
  logLine(`[${step.id}] inicio — ${step.label}`);
  const stepStarted = Date.now();
  const result = spawnSync(step.cmd, step.args, {
    cwd: step.cwd,
    stdio: 'inherit',
    shell: IS_WINDOWS
  });
  const stepSeconds = ((Date.now() - stepStarted) / 1000).toFixed(1);
  if (result.error) {
    logLine(`[${step.id}] ERROR al ejecutar ${step.cmd} (${result.error.message}) tras ${stepSeconds}s`);
    logLine(`GUANTELETE FALLA en [${step.id}]`);
    console.error(
      `\n✗ GUANTELETE FALLA en [${step.id}]: no se pudo ejecutar ${step.cmd} (${result.error.message}).` +
        (step.cmd === 'cargo'
          ? '\n  ¿Está Rust instalado y en el PATH? Los pasos del frontend pueden correr por separado: npm run gauntlet -- format lint typecheck test versions'
          : '')
    );
    process.exit(1);
  }
  if (result.status !== 0) {
    logLine(`[${step.id}] fin — exit ${result.status} tras ${stepSeconds}s`);
    logLine(`GUANTELETE FALLA en [${step.id}]`);
    console.error(`\n✗ GUANTELETE FALLA en [${step.id}] ${step.label} (exit ${result.status}).`);
    process.exit(result.status ?? 1);
  }
  logLine(`[${step.id}] fin — exit 0 en ${stepSeconds}s`);
}

const runSeconds = ((Date.now() - runStarted) / 1000).toFixed(1);
logLine(`GUANTELETE SUPERADO en ${runSeconds}s`);
console.log(`\n✓ GUANTELETE SUPERADO (${selected.map((s) => s.id).join(' → ')})`);
