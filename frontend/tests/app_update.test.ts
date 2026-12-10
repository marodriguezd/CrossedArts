// Tests de la comprobación de actualizaciones de escritorio: la máquina de
// estados (services/appUpdate.ts) contra un puente falso, y el cableado del
// selector (sin Tauri no hay puente y la máquina nace en `unsupported`).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createAppUpdater,
  type AppUpdateState,
  type AppUpdater
} from '../src/services/appUpdate.ts';
import type {
  AvailableUpdate,
  TauriUpdaterBridge,
  UpdateDownloadProgress
} from '../src/platform/tauriUpdater.ts';
import { platformUpdater } from '../src/platform/index.ts';

const UPDATE: AvailableUpdate = { version: '0.9.1', currentVersion: '0.9.0' };

class FakeBridge implements TauriUpdaterBridge {
  checkCalls = 0;
  installCalls = 0;
  relaunchCalls = 0;
  nextCheck: AvailableUpdate | null = UPDATE;
  checkError: Error | null = null;
  installError: Error | null = null;
  relaunchError: Error | null = null;
  /** Progreso emitido por la instalación falsa, en orden. */
  progressScript: UpdateDownloadProgress[] = [];
  /** Si se asigna, checkForUpdate espera a que se resuelva manualmente. */
  checkGate: Promise<void> | null = null;

  async checkForUpdate(): Promise<AvailableUpdate | null> {
    this.checkCalls += 1;
    if (this.checkGate) await this.checkGate;
    if (this.checkError) throw this.checkError;
    return this.nextCheck;
  }

  async downloadAndInstall(
    onProgress?: (progress: UpdateDownloadProgress) => void
  ): Promise<void> {
    this.installCalls += 1;
    for (const progress of this.progressScript) onProgress?.(progress);
    if (this.installError) throw this.installError;
  }

  async relaunch(): Promise<void> {
    this.relaunchCalls += 1;
    if (this.relaunchError) throw this.relaunchError;
  }
}

function collect(updater: AppUpdater): AppUpdateState[] {
  const seen: AppUpdateState[] = [];
  updater.subscribe((state) => seen.push({ ...state }));
  return seen;
}

test('appUpdate: sin puente (web/Capacitor) todo es un no-op en unsupported', async () => {
  const updater = createAppUpdater(undefined);
  assert.equal(updater.getState().status, 'unsupported');
  await updater.check();
  await updater.check({ silent: true });
  await updater.install();
  await updater.restart();
  assert.equal(updater.getState().status, 'unsupported');
  assert.equal(updater.getState().availableVersion, null);
});

test('appUpdate: el selector no expone puente fuera de Tauri (este runner es web)', () => {
  assert.equal(platformUpdater, undefined);
  const updater = createAppUpdater(platformUpdater);
  assert.equal(updater.getState().status, 'unsupported');
});

test('appUpdate: chequeo con actualización → available con ambas versiones', async () => {
  const bridge = new FakeBridge();
  const updater = createAppUpdater(bridge);
  const seen = collect(updater);
  await updater.check();
  const state = updater.getState();
  assert.equal(state.status, 'available');
  assert.equal(state.availableVersion, '0.9.1');
  assert.equal(state.currentVersion, '0.9.0');
  assert.equal(state.error, null);
  assert.ok(seen.some((s) => s.status === 'checking'));
  assert.equal(bridge.checkCalls, 1);
});

test('appUpdate: chequeo sin actualización → up-to-date, sin versión ofrecida', async () => {
  const bridge = new FakeBridge();
  bridge.nextCheck = null;
  const updater = createAppUpdater(bridge);
  await updater.check();
  const state = updater.getState();
  assert.equal(state.status, 'up-to-date');
  assert.equal(state.availableVersion, null);
  // Instalar sin disponible es un no-op.
  await updater.install();
  assert.equal(bridge.installCalls, 0);
});

test('appUpdate: error de chequeo manual → error visible y reintentable', async () => {
  const bridge = new FakeBridge();
  bridge.checkError = new Error('network unreachable');
  const updater = createAppUpdater(bridge);
  await updater.check();
  assert.equal(updater.getState().status, 'error');
  assert.match(updater.getState().error ?? '', /network unreachable/);
  bridge.checkError = null;
  await updater.check();
  assert.equal(updater.getState().status, 'available');
  assert.equal(bridge.checkCalls, 2);
});

test('appUpdate: error en el chequeo silencioso de arranque → vuelve a idle, sin estado de error', async () => {
  const bridge = new FakeBridge();
  bridge.checkError = new Error('offline');
  const updater = createAppUpdater(bridge);
  await updater.check({ silent: true });
  const state = updater.getState();
  assert.equal(state.status, 'idle');
  assert.equal(state.availableVersion, null);
  // El error queda registrado pero no se presenta: nadie pidió el chequeo.
  assert.match(state.error ?? '', /offline/);
});

test('appUpdate: instalar emite progreso (por puntos porcentuales) y termina en installed', async () => {
  const bridge = new FakeBridge();
  // 200 eventos de progreso para un total de 20000: el avance real cruza solo
  // 11 puntos porcentuales enteros (0%…10%). Sin bucketing habría ~200
  // emisiones de estado; la máquina emite al cambiar el punto porcentual.
  bridge.progressScript = Array.from({ length: 200 }, (_, i) => ({
    downloaded: (i + 1) * 10,
    total: 20000
  }));
  const updater = createAppUpdater(bridge);
  await updater.check();
  const seen = collect(updater);
  await updater.install();
  assert.equal(updater.getState().status, 'installed');
  assert.equal(updater.getState().progress, null);
  const installing = seen.filter((s) => s.status === 'installing');
  assert.ok(
    installing.length >= 2 && installing.length <= 15,
    `emisiones installing: ${installing.length} (eventos crudos: 200)`
  );
  const percents = installing
    .map((s) => s.progress)
    .filter((p): p is UpdateDownloadProgress => p !== null && p.total !== null)
    .map((p) => Math.floor((p.downloaded / (p.total as number)) * 100));
  assert.deepEqual(percents, [...percents].sort((a, b) => a - b), 'el progreso nunca retrocede');
});

test('appUpdate: error al instalar conserva la versión y permite reintentar la instalación', async () => {
  const bridge = new FakeBridge();
  bridge.installError = new Error('signature mismatch');
  const updater = createAppUpdater(bridge);
  await updater.check();
  await updater.install();
  let state = updater.getState();
  assert.equal(state.status, 'error');
  assert.equal(state.availableVersion, '0.9.1');
  assert.match(state.error ?? '', /signature mismatch/);
  bridge.installError = null;
  await updater.install();
  state = updater.getState();
  assert.equal(state.status, 'installed');
  assert.equal(bridge.installCalls, 2);
});

test('appUpdate: reiniciar solo desde installed; si relaunch falla, sigue installed con el error', async () => {
  const bridge = new FakeBridge();
  const updater = createAppUpdater(bridge);
  await updater.restart();
  assert.equal(bridge.relaunchCalls, 0, 'sin instalar no se reinicia');
  await updater.check();
  await updater.restart();
  assert.equal(bridge.relaunchCalls, 0, 'available no basta: hay que instalar primero');
  await updater.install();
  bridge.relaunchError = new Error('process plugin unavailable');
  await updater.restart();
  assert.equal(bridge.relaunchCalls, 1);
  let state = updater.getState();
  assert.equal(state.status, 'installed', 'la actualización ya está puesta: no se pierde el estado');
  assert.match(state.error ?? '', /process plugin unavailable/);
  bridge.relaunchError = null;
  await updater.restart();
  assert.equal(bridge.relaunchCalls, 2);
  state = updater.getState();
  assert.equal(state.status, 'installed');
});

test('appUpdate: chequeos concurrentes se funden en una sola llamada al puente', async () => {
  const bridge = new FakeBridge();
  let release!: () => void;
  bridge.checkGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const updater = createAppUpdater(bridge);
  const first = updater.check();
  const second = updater.check();
  release();
  await Promise.all([first, second]);
  assert.equal(bridge.checkCalls, 1);
  assert.equal(updater.getState().status, 'available');
});

test('appUpdate: dispose() ignora la finalización tardía de un chequeo en vuelo', async () => {
  const bridge = new FakeBridge();
  let release!: () => void;
  bridge.checkGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const updater = createAppUpdater(bridge);
  const seen = collect(updater);
  const inFlight = updater.check();
  updater.dispose();
  const countAtDispose = seen.length;
  release();
  await inFlight;
  assert.equal(seen.length, countAtDispose, 'ninguna emisión tras dispose');
  assert.equal(updater.getState().status, 'checking', 'el estado queda congelado donde estaba');
});

test('appUpdate: un listener que lanza no rompe el ciclo ni a los demás listeners', async () => {
  const bridge = new FakeBridge();
  const updater = createAppUpdater(bridge);
  const seen: AppUpdateState[] = [];
  updater.subscribe(() => {
    throw new Error('buggy listener');
  });
  updater.subscribe((state) => seen.push({ ...state }));
  await updater.check();
  assert.equal(updater.getState().status, 'available');
  assert.ok(seen.some((s) => s.status === 'available'));
});
