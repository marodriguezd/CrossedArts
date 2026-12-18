// Guardarraíl de paquete: el hub de escritorio sirve el frontend compilado
// desde una carpeta `dist/`, y en una app INSTALADA el único candidato de
// `resolve_dist_dir` (src-tauri/src/hub.rs) que puede existir es el resource
// dir — y Tauri solo copia al paquete lo que `bundle.resources` declara.
//
// La 1.0.1 se publicó sin esa declaración: ni la AppImage ni el .deb llevaban
// un solo index.html, el hub arrancaba con «no dist/ directory found; API
// works, the frontend will 404» y el cliente web (el móvil o la tablet que
// abre la dirección del hub) recibía un 404, mientras la API funcionaba y
// toda la suite pasaba — en desarrollo el dist existe junto al repo y el
// candidato por cwd lo encontraba. Lo cazó la sesión de dispositivos sobre
// el binario publicado, no un test.
//
// Este test pinea el contrato por los dos lados para que la clase de fallo
// no vuelva en silencio:
//   1. `build.frontendDist` de tauri.conf.json es el dist del frontend.
//   2. `bundle.resources` declara ESE mismo directorio como recurso del
//      paquete, en una forma que aterriza donde el resolver busca: mapa
//      con destino `dist` (→ <resource-dir>/dist) o array con la fuente
//      (→ <resource-dir>/_up_/dist si la fuente sube un nivel).
//   3. `resolve_dist_dir` en hub.rs sigue probando `<resource-dir>/dist` y
//      `<resource-dir>/_up_/dist` tras `resource_dir()`.
//
// La otra mitad del mecanismo vive en el workflow de release
// (.github/workflows/tauri-release.yml): un paso por plataforma comprueba
// que el artefacto empaquetado contiene `dist/index.html`. Este test pinea
// la declaración; aquel paso pinea el paquete.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CONF = fileURLToPath(new URL('../src-tauri/tauri.conf.json', import.meta.url));
const HUB_RS = fileURLToPath(new URL('../src-tauri/src/hub.rs', import.meta.url));

const conf = JSON.parse(readFileSync(CONF, 'utf8'));
const hubRs = readFileSync(HUB_RS, 'utf8');

// Normaliza una ruta declarada en tauri.conf.json (relativa a src-tauri/)
// a segmentos sin `.` ni `..` sueltos: '../dist' → ['..', 'dist'] se queda
// como está; lo que comparamos es la identidad del directorio, no su texto.
function segments(p: string): string[] {
  return p
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s !== '' && s !== '.');
}

function sameDir(a: string, b: string): boolean {
  const sa = segments(a);
  const sb = segments(b);
  return sa.length === sb.length && sa.every((s, i) => s === sb[i]);
}

test('HUBDIST.1 build.frontendDist es el dist del frontend (../dist desde src-tauri)', () => {
  assert.equal(typeof conf.build?.frontendDist, 'string', 'tauri.conf.json debe declarar build.frontendDist');
  assert.ok(
    sameDir(conf.build.frontendDist, '../dist'),
    `frontendDist debe ser el dist del frontend (../dist); es ${conf.build.frontendDist}`
  );
});

test('HUBDIST.2 bundle.resources empaqueta ese dist donde el resolver del hub lo busca', () => {
  const distSource = conf.build.frontendDist as string;
  const resources = conf.bundle?.resources;
  assert.ok(
    resources !== undefined && resources !== null,
    'bundle.resources debe existir: sin él el paquete no lleva dist/ y el hub no puede servir la interfaz (404)'
  );
  if (Array.isArray(resources)) {
    assert.ok(
      resources.some((entry) => typeof entry === 'string' && sameDir(entry, distSource)),
      `bundle.resources (array) debe incluir el dist del frontend (${distSource}); aterriza en <resource-dir>/_up_/dist`
    );
    return;
  }
  assert.equal(typeof resources, 'object', 'bundle.resources debe ser un mapa fuente→destino o un array de fuentes');
  const hit = Object.entries(resources as Record<string, string>).find(([source]) => sameDir(source, distSource));
  assert.ok(
    hit,
    `bundle.resources debe declarar el dist del frontend (${distSource}) como recurso; claves: ${Object.keys(resources).join(', ') || '(ninguna)'}`
  );
  assert.equal(
    hit![1],
    'dist',
    `el destino del recurso del dist debe ser "dist" (aterriza en <resource-dir>/dist, el candidato del resolver); es ${hit![1]}`
  );
});

test('HUBDIST.3 resolve_dist_dir sigue probando <resource-dir>/dist y <resource-dir>/_up_/dist', () => {
  const start = hubRs.indexOf('pub fn resolve_dist_dir');
  assert.ok(start >= 0, 'hub.rs debe conservar resolve_dist_dir');
  const body = hubRs.slice(start, hubRs.indexOf('\n}', start));
  const resourceAt = body.indexOf('resource_dir()');
  assert.ok(resourceAt >= 0, 'resolve_dist_dir debe consultar app.path().resource_dir()');
  const after = body.slice(resourceAt, resourceAt + 400);
  assert.ok(
    after.includes('join("dist")'),
    'tras resource_dir() el resolver debe probar <resource-dir>/dist (join("dist"))'
  );
  assert.ok(
    after.includes('join("_up_/dist")'),
    'tras resource_dir() el resolver debe probar <resource-dir>/_up_/dist (join("_up_/dist"))'
  );
});
