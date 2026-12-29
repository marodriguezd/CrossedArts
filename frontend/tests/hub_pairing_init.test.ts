// Pre-emparejamiento sin ruido (menor M2): en la primera visita de un cliente hub,
// HubAdapter.runOpen lanza por diseño el fallo hub-pairing («No hub token stored.»)
// como puerta de emparejamiento, pero el catch de init de useAppData lo registraba
// con console.error como si fuera un error. Estos tests montan el hook en un
// entorno cliente hub real (jsdom en el puerto 18731) y prueban que la puerta se
// sigue exponiendo como initError SIN pasar por consola, y que un fallo genérico
// de init se sigue registrando igual que siempre.
import test, { before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Root } from 'react-dom/client';
import type { AppDataState } from '../src/hooks/useAppData.ts';
import type { DbInitFailure } from '../src/platform/index.ts';

let createElementFn: typeof import('react').createElement;
let useEffectFn: typeof import('react').useEffect;
let actFn: typeof import('react').act;
let createRootFn: (container: Element) => Root;
let useAppDataFn: typeof import('../src/hooks/useAppData.ts').useAppData;
let shouldLogInitFailureFn: typeof import('../src/hooks/useAppData.ts').shouldLogInitFailure;
let platformIndex: typeof import('../src/platform/index.ts');

let latest: AppDataState | null = null;
let current: { root: Root; container: HTMLDivElement } | null = null;

const errorCalls: unknown[][] = [];
const originalConsoleError = console.error;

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

function initErrorCalls(): unknown[][] {
  return errorCalls.filter((args) => args[0] === 'Error inicializando base de datos:');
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

  console.error = (...args: unknown[]) => {
    errorCalls.push(args);
  };

  const React = await import('react');
  createElementFn = React.createElement;
  useEffectFn = React.useEffect;
  actFn = React.act;
  const client = await import('react-dom/client');
  createRootFn = client.createRoot as (container: Element) => Root;

  platformIndex = await import('../src/platform/index.ts');
  const hookModule = await import('../src/hooks/useAppData.ts');
  useAppDataFn = hookModule.useAppData;
  shouldLogInitFailureFn = hookModule.shouldLogInitFailure;

  // Primera visita: ningún token emparejado en el almacenamiento.
  window.localStorage.removeItem(platformIndex.HUB_TOKEN_STORAGE_KEY);
});

after(() => {
  console.error = originalConsoleError;
});

afterEach(async () => {
  await unmountCurrent();
  latest = null;
  errorCalls.length = 0;
});

test('hub pairing init: la decisión de registrar solo excluye la puerta de emparejamiento', () => {
  const failure = (code: DbInitFailure['code']): DbInitFailure => ({ code, message: 'm', retryable: true });
  assert.equal(shouldLogInitFailureFn(failure('hub-pairing')), false);
  assert.equal(shouldLogInitFailureFn(failure('unknown')), true);
  assert.equal(shouldLogInitFailureFn(failure('storage-unavailable')), true);
  assert.equal(shouldLogInitFailureFn(failure('corrupt-storage')), true);
});

test('hub pairing init: la primera visita expone la puerta sin registrarla como error', async () => {
  // Premisa del fichero: en el puerto 18731 el selector elige el cliente hub, y
  // sin token su open real lanza el fallo hub-pairing por diseño.
  assert.equal(platformIndex.platformAdapter, platformIndex.hubAdapter);
  await mountProbe();
  assert.ok(latest);
  assert.equal(latest.loading, false);
  // La puerta sigue siendo estado de primera clase: la UI muestra HubPairing.
  assert.equal(latest.initError?.code, 'hub-pairing');
  // Pero ya no pasa por la consola como un error de inicialización.
  assert.deepEqual(initErrorCalls(), []);
});

test('hub pairing init: un fallo genérico de init se sigue registrando como error', async () => {
  const hub = platformIndex.hubAdapter as unknown as Record<string, unknown>;
  const originalOpen = hub['openDatabase'];
  hub['openDatabase'] = async () => {
    throw {
      failure: { code: 'storage-unavailable', message: 'sin almacenamiento', retryable: true, detail: 'boom' }
    };
  };
  try {
    await mountProbe();
  } finally {
    hub['openDatabase'] = originalOpen;
  }
  assert.ok(latest);
  assert.equal(latest.initError?.code, 'storage-unavailable');
  const calls = initErrorCalls();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], 'boom');
});

test('hub pairing init: el registro condicionado queda pineado en la fuente del hook', () => {
  const hook = readFileSync(new URL('../src/hooks/useAppData.ts', import.meta.url), 'utf8');
  assert.ok(
    hook.includes('if (shouldLogInitFailure(failure))'),
    'el console.error de init debe quedar tras la decisión shouldLogInitFailure'
  );
  assert.ok(
    hook.includes("console.error('Error inicializando base de datos:'"),
    'el mensaje de registro de los demás fallos no cambia'
  );
});
