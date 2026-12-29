// Refresco en directo del hub (menor M1): el contrato onExternalChange existía y los
// adapters del hub lo emiten al reemplazar la base, pero ninguna parte de la UI se
// suscribía — la vista abierta del anfitrión seguía con los datos viejos hasta
// remontar. Estos tests montan useAppData en un entorno cliente hub real (jsdom en
// el puerto 18731, donde el selector elige el singleton hubAdapter) y prueban la
// conexión: emisión externa -> refreshData -> dataVersion avanza.
import test, { before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Root } from 'react-dom/client';
import type { AppDataState } from '../src/hooks/useAppData.ts';

let createElementFn: typeof import('react').createElement;
let useEffectFn: typeof import('react').useEffect;
let actFn: typeof import('react').act;
let createRootFn: (container: Element) => Root;
let useAppDataFn: typeof import('../src/hooks/useAppData.ts').useAppData;
let shouldSubscribeExternalChangeFn: typeof import('../src/hooks/useAppData.ts').shouldSubscribeExternalChange;
let platformIndex: typeof import('../src/platform/index.ts');
let daoRef: typeof import('../src/db/dao.ts').dao;

let latest: AppDataState | null = null;
let current: { root: Root; container: HTMLDivElement } | null = null;
let ensureFreshCalls = 0;

const daoOriginals = new Map<string, unknown>();
const DAO_STUBS: Record<string, unknown> = {
  getKPIs: async () => null,
  getCourses: async () => [],
  getBooks: async () => [],
  getFlashcards: async () => [],
  getNotes: async () => [],
  getRecentStudySessions: async () => [],
  getLearningResources: async () => [],
  getAllPracticeWork: async () => [],
  getGoals: async () => [],
  getDemoResourceIds: async () => [],
  getDemoItemIds: async () => [],
  hasDemoData: async () => false,
  hasAnyData: async () => false
};

function Probe(): null {
  const state = useAppDataFn(null);
  useEffectFn(() => {
    latest = state;
  });
  return null;
}

async function settle(): Promise<void> {
  await actFn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
  await actFn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
}

async function mountProbe(): Promise<void> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRootFn(container);
  current = { root, container };
  await actFn(async () => {
    root.render(createElementFn(Probe));
  });
  await settle();
}

async function unmountCurrent(): Promise<void> {
  if (!current) return;
  const { root, container } = current;
  current = null;
  await actFn(async () => {
    root.unmount();
  });
  container.remove();
}

before(async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost:18731/',
    pretendToBeVisual: true
  });
  const { window } = dom;
  const install = (name: string, value: unknown) => {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  };
  install('window', window);
  install('document', window.document);
  install('navigator', window.navigator);
  install('localStorage', window.localStorage);
  install('HTMLElement', window.HTMLElement);
  install('Element', window.Element);
  install('Node', window.Node);
  install('MutationObserver', window.MutationObserver);
  install('Event', window.Event);
  install('CustomEvent', window.CustomEvent);
  install('getComputedStyle', window.getComputedStyle.bind(window));
  install('requestAnimationFrame', window.requestAnimationFrame.bind(window));
  install('cancelAnimationFrame', window.cancelAnimationFrame.bind(window));
  install('IS_REACT_ACT_ENVIRONMENT', true);

  const React = await import('react');
  createElementFn = React.createElement;
  useEffectFn = React.useEffect;
  actFn = React.act;
  const client = await import('react-dom/client');
  createRootFn = client.createRoot as (container: Element) => Root;

  platformIndex = await import('../src/platform/index.ts');
  const hookModule = await import('../src/hooks/useAppData.ts');
  useAppDataFn = hookModule.useAppData;
  shouldSubscribeExternalChangeFn = hookModule.shouldSubscribeExternalChange;
  daoRef = (await import('../src/db/dao.ts')).dao;

  // La capa de datos queda sustituida por stubs vacíos: lo que se prueba es la
  // conexión suscripción -> refreshData, no las consultas (cubiertas por la
  // suite del DAO) ni ensureFresh/openDatabase del hub (suite del adapter).
  for (const [name, stub] of Object.entries(DAO_STUBS)) {
    daoOriginals.set(name, (daoRef as Record<string, unknown>)[name]);
    (daoRef as Record<string, unknown>)[name] = stub;
  }
  const hub = platformIndex.hubAdapter as unknown as Record<string, unknown>;
  hub['__openOriginal'] = hub['openDatabase'];
  hub['openDatabase'] = async () => {};
  hub['__ensureOriginal'] = hub['ensureFresh'];
  hub['ensureFresh'] = async () => {
    ensureFreshCalls++;
  };
});

after(() => {
  for (const [name, original] of daoOriginals) {
    (daoRef as Record<string, unknown>)[name] = original;
  }
  const hub = platformIndex.hubAdapter as unknown as Record<string, unknown>;
  hub['openDatabase'] = hub['__openOriginal'];
  hub['ensureFresh'] = hub['__ensureOriginal'];
});

afterEach(async () => {
  await unmountCurrent();
  latest = null;
});

test('hub live refresh: la puerta de identidad solo admite a los adapters del hub', () => {
  // Premisa del fichero: en el puerto 18731 el selector elige el cliente hub.
  assert.equal(platformIndex.platformAdapter, platformIndex.hubAdapter);
  assert.equal(shouldSubscribeExternalChangeFn(platformIndex.tauriAdapter), true);
  assert.equal(shouldSubscribeExternalChangeFn(platformIndex.hubAdapter), true);
  // El web emite por la transición a stale-other-tab (flujo de banner) y el de
  // Capacitor delega en un adapter interno: ambos quedan fuera a propósito.
  assert.equal(shouldSubscribeExternalChangeFn(platformIndex.webAdapter), false);
  assert.equal(shouldSubscribeExternalChangeFn(platformIndex.capacitorAdapter), false);
});

test('hub live refresh: una emisión externa refresca los datos sin remontar', async () => {
  ensureFreshCalls = 0;
  await mountProbe();
  assert.ok(latest);
  assert.equal(latest.loading, false);
  // El init completa un refreshData: la versión de datos avanzó a 1.
  assert.equal(latest.dataVersion, 1);
  assert.equal(ensureFreshCalls, 1);

  // El otro extremo reemplazó la base y el adapter lo anuncia: la vista abierta
  // recibe datos nuevos sin remontar ni reiniciar.
  await actFn(async () => {
    (platformIndex.hubAdapter as unknown as { emitExternalChange: () => void }).emitExternalChange();
  });
  await settle();
  assert.equal(latest.dataVersion, 2);
  assert.equal(ensureFreshCalls, 2);

  // Al desmontar, la suscripción se da de baja: otra emisión ya no refresca.
  await unmountCurrent();
  (platformIndex.hubAdapter as unknown as { emitExternalChange: () => void }).emitExternalChange();
  await settle();
  assert.equal(ensureFreshCalls, 2);
});

test('hub live refresh: la suscripción queda pineada en la fuente del hook', () => {
  const hook = readFileSync(new URL('../src/hooks/useAppData.ts', import.meta.url), 'utf8');
  assert.ok(
    hook.includes('shouldSubscribeExternalChange(platformAdapter)'),
    'el efecto debe pasar por la puerta de identidad'
  );
  assert.ok(
    hook.includes('platformAdapter.onExternalChange('),
    'el efecto debe suscribirse a onExternalChange del adapter seleccionado'
  );
});
