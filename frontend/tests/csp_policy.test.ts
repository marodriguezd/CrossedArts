import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// La CSP mínima adoptada en la pasada 0 (D4) vive en DOS hogares con el MISMO
// texto exacto: la meta de index.html (web/Pages y WebViews) y app.security.csp
// de tauri.conf.json (shell de escritorio). Este test la pinea: quitarla,
// ampliarla o tocar el script en línea del tema sin actualizar su hash rompe
// la suite. Cada directiva está justificada en el informe del spike
// (hidden_files/shadcn-1.0/spike-radix-csp.md, fuera del repo).
//
// Ampliación de la pasada 6 (una sola fuente, solo connect-src):
// `https://raw.githubusercontent.com` es el origen del WASM «model lib» de
// WebLLM. La app crea el motor con el appConfig predefinido de
// @mlc-ai/web-llm, cuyos registros fijan model_lib bajo
// raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/… y el motor lo trae
// con fetch(...).arrayBuffer() antes de compilarlo — la compilación la sigue
// cubriendo 'wasm-unsafe-eval' de script-src, y ningún JS se carga ni se
// evalúa desde ese origen: por eso entra SOLO en connect-src (CSP.5 lo
// pinea). Evidencia completa en el informe de la pieza P6.2 (fuera del repo).

const EXPECTED_POLICY =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-n+G7tG3MrqwN0ozwIu/2UemkdbWI37OCtuuNKAlIgCY='; " +
  "style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob: http://*:18731 asset: http://asset.localhost; " +
  "media-src 'self' blob: http://*:18731 asset: http://asset.localhost; " +
  "font-src 'self'; " +
  "connect-src 'self' ipc: http://ipc.localhost https://generativelanguage.googleapis.com " +
  'https://aiplatform.googleapis.com https://api.openai.com ' +
  'https://crossedarts-gemini-proxy.marodriguezd.workers.dev https://huggingface.co ' +
  'https://*.huggingface.co https://*.hf.co https://raw.githubusercontent.com ' +
  'http://localhost:11434 http://*:18731; ' +
  "worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; manifest-src 'self'";

const html = readFileSync(path.resolve('index.html'), 'utf8');

test('CSP.1 la meta CSP de index.html es exactamente la política pineada', () => {
  const match = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/);
  assert.ok(match, 'index.html debe declarar la meta Content-Security-Policy');
  assert.equal(match![1], EXPECTED_POLICY);
});

test('CSP.2 tauri.conf.json declara la misma política exacta en app.security.csp', () => {
  const conf = JSON.parse(readFileSync(path.resolve('src-tauri/tauri.conf.json'), 'utf8'));
  assert.equal(conf.app.security.csp, EXPECTED_POLICY);
});

test('CSP.3 el hash de la política es el del script en línea del tema de index.html', () => {
  const script = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(script, 'index.html conserva su script en línea de tema previo al primer pintado');
  const hash = createHash('sha256').update(script![1], 'utf8').digest('base64');
  assert.ok(
    EXPECTED_POLICY.includes(`'sha256-${hash}'`),
    'Si el script del tema cambia, su nuevo hash debe entrar en la política (y en este pin) en el mismo cambio'
  );
});

test('CSP.4 la política no contiene comodines desnudos ni eval de JavaScript', () => {
  const tokens = EXPECTED_POLICY.split(/[;\s]+/).filter(Boolean);
  assert.ok(!tokens.includes('*'), 'Sin comodín * desnudo en ninguna directiva');
  assert.ok(!tokens.includes("'unsafe-eval'"), "Sin 'unsafe-eval': solo se permite compilar WebAssembly");
});

test('CSP.5 el origen del model lib de WebLLM entra solo en connect-src', () => {
  const directives = new Map(
    EXPECTED_POLICY.split(';').map((part) => {
      const tokens = part.trim().split(/\s+/).filter(Boolean);
      return [tokens[0], tokens.slice(1)] as const;
    })
  );
  const origin = 'https://raw.githubusercontent.com';
  assert.ok(
    directives.get('connect-src')?.includes(origin),
    'connect-src debe permitir el fetch del WASM model lib de WebLLM'
  );
  for (const name of ['script-src', 'worker-src', 'img-src', 'media-src', 'font-src', 'default-src']) {
    assert.ok(
      !directives.get(name)?.includes(origin),
      `${name} no debe abrirse al origen del model lib: no se carga código ni media desde él`
    );
  }
});
