// Guardarraíles de la navegación de flota (tema «Nuevo») y de su convivencia
// con la navegación Legacy:
//
// - FLEETNAV.1: el módulo canónico FleetNavBar es una copia vendored de Zen y
//   NO se edita localmente: su SHA-256 queda fijado aquí. Para actualizarlo
//   se vuelve a copiar del repo canónico (Zen, src/components/nav/
//   FleetNavBar.tsx) y se actualiza este hash en el mismo cambio — nunca se
//   «arregla» el fichero en esta repo. El tema se aplica sobrescribiendo las
//   variables --fleetnav-* (index.css), que es el contrato del módulo.
// - FLEETNAV.2/.3: el tema de navegación persiste en localStorage y Legacy es
//   el default (solo un «new» exacto guardado activa el tema nuevo).
// - FLEETNAV.4/.5: el Shell renderiza una u otra navegación según el tema y
//   Ajustes → Apariencia expone el conmutador; la croma Legacy (sidebar y
//   hamburguesa) sigue presente para su modo.
// - FLEETNAV.6/.7: las variables --fleetnav-* se fijan una sola vez en
//   index.css desde los tokens --c-* de la casa, en claro y en oscuro; el
//   rail de escritorio las consume sin definir valores propios.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getStoredNavTheme, persistNavTheme, setNavTheme } from '../src/hooks/useNavTheme.ts';

const readSource = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** SHA-256 del FleetNavBar canónico de Zen en el momento de la adopción. */
const CANONICAL_FLEET_NAV_BAR_SHA256 = '9832deef8e301a9155bd1957ed1cf18614b3b2f81631ea4ac426fdbb64b56c0d';

test('FLEETNAV.1 el módulo canónico es byte-idéntico al de Zen (vendored, no se edita)', () => {
  const bytes = readFileSync(new URL('../src/components/nav/FleetNavBar.tsx', import.meta.url));
  const hash = createHash('sha256').update(bytes).digest('hex');
  assert.equal(
    hash,
    CANONICAL_FLEET_NAV_BAR_SHA256,
    'FleetNavBar.tsx difiere del canónico de Zen: se restaura la copia exacta y, si la actualización es deliberada, se copia de nuevo desde Zen y se actualiza este hash en el mismo cambio'
  );
});

function installWindow(store: Map<string, string>): void {
  (globalThis as unknown as { window: unknown }).window = {
    localStorage: {
      getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
      setItem: (key: string, value: string) => {
        store.set(key, value);
      }
    }
  };
}

function uninstallWindow(): void {
  delete (globalThis as unknown as { window?: unknown }).window;
}

test('FLEETNAV.2 sin elección guardada, el tema de navegación es Legacy', () => {
  uninstallWindow();
  assert.equal(getStoredNavTheme(), 'legacy', 'Sin window (SSR/tests) el tema es Legacy');

  const store = new Map<string, string>();
  installWindow(store);
  try {
    assert.equal(getStoredNavTheme(), 'legacy', 'Sin valor guardado el tema es Legacy');
    store.set('crossedarts-nav-theme', 'new');
    assert.equal(getStoredNavTheme(), 'new', 'Un «new» exacto activa el tema nuevo');
    store.set('crossedarts-nav-theme', 'oscuro');
    assert.equal(getStoredNavTheme(), 'legacy', 'Cualquier otro valor cae a Legacy');
  } finally {
    uninstallWindow();
  }
});

test('FLEETNAV.3 setNavTheme persiste la elección bajo crossedarts-nav-theme', () => {
  const store = new Map<string, string>();
  installWindow(store);
  try {
    setNavTheme('new');
    assert.equal(store.get('crossedarts-nav-theme'), 'new', 'La elección se persiste al cambiar');
    assert.equal(getStoredNavTheme(), 'new', 'Y se lee de vuelta desde el almacenamiento');
    persistNavTheme('legacy');
    assert.equal(store.get('crossedarts-nav-theme'), 'legacy', 'persistNavTheme escribe la misma clave');
    setNavTheme('legacy');
  } finally {
    uninstallWindow();
  }
});

test('FLEETNAV.4 el Shell elige la navegación según el tema y conserva la Legacy intacta', () => {
  const shell = readSource('../src/components/layout/Shell.tsx');

  assert.ok(shell.includes('useNavTheme'), 'El Shell lee el tema de navegación compartido');
  assert.ok(shell.includes("navTheme === 'new'"), 'El tema nuevo es una elección explícita, no el default');
  assert.ok(shell.includes('<FleetNavBar'), 'El tema nuevo monta la barra canónica en móvil');
  assert.ok(shell.includes('<FleetNavRail'), 'El tema nuevo monta el rail vertical en escritorio');
  assert.ok(shell.includes("id: 'more'"), 'La barra lleva el segmento «Más»');
  assert.ok(shell.includes("t('nav.more')"), 'El rótulo de «Más» sale del diccionario');

  // La croma Legacy sigue ahí para su modo: sidebar de escritorio y
  // hamburguesa que abre el mismo cajón.
  assert.ok(shell.includes('<aside'), 'La sidebar Legacy sigue presente');
  assert.ok(shell.includes('DrawerTrigger'), 'La hamburguesa Legacy sigue abriendo el cajón');
  assert.ok(shell.includes("t('shell.openNav')"), 'La hamburguesa conserva su nombre accesible');
});

test('FLEETNAV.5 Ajustes → Apariencia expone el conmutador Legacy/Nuevo', () => {
  const appearance = readSource('../src/components/settings/AppearanceSection.tsx');

  assert.ok(appearance.includes('NavThemeToggle'), 'Existe el conmutador del tema de navegación');
  assert.ok(appearance.includes('useNavTheme'), 'El conmutador escribe en la misma fuente de verdad que lee el Shell');
  assert.ok(appearance.includes('<RadioGroup'), 'El conmutador es un RadioGroup, como el de claro/oscuro');
  assert.ok(appearance.includes('value={navTheme}'), 'El RadioGroup se liga al tema de navegación vigente');
  assert.ok(appearance.includes("t('settings.navTheme.legacy')"), 'La opción Legacy se etiqueta desde el diccionario');
  assert.ok(appearance.includes("t('settings.navTheme.new')"), 'La opción Nuevo se etiqueta desde el diccionario');
});

test('FLEETNAV.6 las variables --fleetnav-* se fijan en index.css desde los tokens de la casa, en ambos temas', () => {
  const css = readSource('../src/index.css');
  const count = (needle: string) => css.split(needle).length - 1;

  assert.equal(count('--fleetnav-surface: rgb(var(--c-surface)'), 2, 'Superficie esmerilada: claro y oscuro');
  assert.equal(count('--fleetnav-border: rgb(var(--c-line))'), 2, 'Borde: claro y oscuro');
  assert.equal(count('--fleetnav-selected-bg: rgb(var(--c-accent))'), 2, 'Bloque seleccionado = acento índigo/iris');
  assert.equal(
    count('--fleetnav-selected-fg: rgb(var(--c-on-accent))'),
    2,
    'Contenido del bloque = tinta sobre acento'
  );
  assert.equal(count('--fleetnav-fg: rgb(var(--c-muted))'), 2, 'No seleccionado = tinta muted');
});

test('FLEETNAV.7 el rail consume el contrato --fleetnav-* sin definir valores propios', () => {
  const rail = readSource('../src/components/nav/FleetNavRail.tsx');

  assert.ok(
    rail.includes("backgroundColor: 'var(--fleetnav-surface)'"),
    'El rail se tiñe con la superficie del contrato'
  );
  assert.ok(rail.includes("'var(--fleetnav-selected-bg)'"), 'El bloque seleccionado usa el fondo del contrato');
  assert.ok(rail.includes('rounded-[1.5rem]'), 'El contenedor lleva el radio canónico de 1.5rem');
  assert.ok(rail.includes('rounded-[1rem]'), 'El bloque seleccionado lleva el radio squircle de 1rem');
  assert.ok(!/--fleetnav-[a-z-]+:/.test(rail), 'El rail no define variables --fleetnav-* propias: viven en index.css');
});
