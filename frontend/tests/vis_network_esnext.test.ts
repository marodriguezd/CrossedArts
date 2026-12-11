// Guardarraíl estructural: vis-network y vis-data se importan SOLO en su
// build `esnext`.
//
// La regla (AGENTS.md, pitfalls) es que los builds `peer`/`umd` de
// vis-network empaquetan un core-js cuyo `Set` no tiene `Symbol.iterator`,
// lo que rompe `new Network()`. Hasta ahora era solo disciplina («no
// "arregles" estos imports»); este test lo convierte en enforcement:
// ningún import desnudo de 'vis-network' o 'vis-data' en todo src/, y la
// página del grafo sigue importando los builds esnext.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extname, join, relative } from 'node:path';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

const BARE_IMPORTS: { pattern: RegExp; label: string }[] = [
  { pattern: /from\s+['"]vis-network['"]/, label: "import desnudo de 'vis-network'" },
  { pattern: /from\s+['"]vis-data['"]/, label: "import desnudo de 'vis-data'" },
  { pattern: /import\s*\(\s*['"]vis-network['"]\s*\)/, label: "import() desnudo de 'vis-network'" },
  { pattern: /import\s*\(\s*['"]vis-data['"]\s*\)/, label: "import() desnudo de 'vis-data'" }
];

function isComment(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('{/*');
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

test('vis-network: no bare vis-network/vis-data imports anywhere in src/', () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const key = relative(SRC, file).split('\\').join('/');
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        if (isComment(line)) return;
        for (const { pattern, label } of BARE_IMPORTS) {
          if (pattern.test(line)) {
            offenders.push(`${key}:${index + 1}: ${label} — ${line.trim()}`);
          }
        }
      });
  }
  assert.deepEqual(
    offenders,
    [],
    `vis-network/vis-data solo se importan como 'vis-network/esnext' y 'vis-data/esnext':\n${offenders.join('\n')}`
  );
});

test('vis-network: KnowledgeGraph keeps importing the esnext builds', () => {
  const page = readFileSync(join(SRC, 'pages', 'KnowledgeGraph.tsx'), 'utf8');
  assert.ok(
    /from\s+['"]vis-network\/esnext['"]/.test(page),
    "pages/KnowledgeGraph.tsx debe importar 'vis-network/esnext'"
  );
  assert.ok(/from\s+['"]vis-data\/esnext['"]/.test(page), "pages/KnowledgeGraph.tsx debe importar 'vis-data/esnext'");
});
