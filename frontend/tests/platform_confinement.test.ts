// Guardarraíl estructural: la detección de plataforma vive SOLO en src/platform/.
//
// La regla (AGENTS.md, «Plataforma y adaptadores») es que ningún call site fuera
// de `frontend/src/platform/` sondea el entorno: ni `window.__TAURI_INTERNALS__`,
// ni el global de Capacitor, ni imports directos de `@tauri-apps/*` o
// `@capacitor/*`. Todo el código consume el adapter que elige
// `platform/index.ts` (`resolveAdapterKind`). Hasta ahora esto era solo
// disciplina; este test lo convierte en enforcement.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extname, join, relative } from 'node:path';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const PLATFORM_DIR = join(SRC, 'platform');

const FORBIDDEN: { pattern: RegExp; label: string }[] = [
  { pattern: /__TAURI_INTERNALS__/, label: 'window.__TAURI_INTERNALS__' },
  { pattern: /__TAURI__/, label: '__TAURI__' },
  { pattern: /from\s+['"]@tauri-apps\//, label: "import de '@tauri-apps/*'" },
  { pattern: /from\s+['"]@capacitor\//, label: "import de '@capacitor/*'" },
  { pattern: /\bwindow\.Capacitor\b/, label: 'window.Capacitor' },
  { pattern: /\bisNativePlatform\b/, label: 'isNativePlatform' },
];

function isComment(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed.startsWith('//') ||
    trimmed.startsWith('*') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('{/*')
  );
}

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

test('platform confinement: no platform probing outside src/platform/', () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(SRC)) {
    if (file.startsWith(PLATFORM_DIR)) continue;
    const key = relative(SRC, file).split('\\').join('/');
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        if (isComment(line)) return;
        for (const { pattern, label } of FORBIDDEN) {
          if (pattern.test(line)) {
            offenders.push(`${key}:${index + 1}: ${label} — ${line.trim()}`);
          }
        }
      });
  }
  assert.deepEqual(
    offenders,
    [],
    `La detección de plataforma pertenece a src/platform/ (selector único):\n${offenders.join('\n')}`
  );
});

test('platform confinement: the hub port agrees between the TS selector and the Rust hub', () => {
  const selector = readFileSync(join(PLATFORM_DIR, 'index.ts'), 'utf8');
  const tsPort = selector.match(/export const HUB_PORT = '(\d+)'/);
  assert.ok(tsPort, 'platform/index.ts debe exportar HUB_PORT como literal');

  const hubRsPath = fileURLToPath(new URL('../src-tauri/src/hub.rs', import.meta.url));
  const hubRs = readFileSync(hubRsPath, 'utf8');
  const rsPort = hubRs.match(/const HUB_PORT: u16 = (\d+);/);
  assert.ok(rsPort, 'src-tauri/src/hub.rs debe declarar HUB_PORT como literal');

  assert.equal(
    tsPort[1],
    rsPort[1],
    `El puerto del hub diverge: TS=${tsPort[1]} Rust=${rsPort[1]} (el HubAdapter se elige por puerto)`
  );
});
