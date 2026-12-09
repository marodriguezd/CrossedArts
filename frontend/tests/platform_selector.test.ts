/**
 * Tests for the platform selector (`frontend/src/platform/index.ts`):
 * Tauri wins, then the Capacitor shell, then the hub port, then the
 * web. The decision is pure (`resolveAdapterKind`) so the environments
 * are covered without reloading the module with a faked `window`.
 *
 * In this Node run there is no `window` at all, so the exported
 * singleton must be the web adapter.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HUB_PORT,
  hubAdapter,
  platformAdapter,
  platformPairWithHub,
  resolveAdapterKind,
  tauriAdapter
} from '../src/platform/index.ts';
import { capacitorAdapter } from '../src/platform/capacitorAdapter.ts';

test('platform selector: Tauri wins, then the hub port, then the web', () => {
  assert.equal(resolveAdapterKind(true, ''), 'tauri');
  assert.equal(resolveAdapterKind(true, HUB_PORT), 'tauri');
  assert.equal(resolveAdapterKind(false, HUB_PORT), 'hub');
  assert.equal(resolveAdapterKind(false, '5173'), 'web');
  assert.equal(resolveAdapterKind(false, ''), 'web');
  assert.equal(HUB_PORT, '18731');
});

test('platform selector: no window in Node means the web adapter', async () => {
  assert.equal(platformAdapter.kind, 'web');
  assert.equal(await platformAdapter.getHubLanUrl(), null);
  // The mobile pairing helper only exists when the Capacitor shell is
  // the selected adapter — in the browser it is undefined and the
  // pairing screen keeps its same-origin behavior.
  assert.equal(platformPairWithHub, undefined);
});

test('platform selector: the Capacitor shell outranks the hub port, not Tauri', () => {
  assert.equal(resolveAdapterKind(false, '', true), 'capacitor');
  // A native shell is never the hub web client, whatever port it runs on.
  assert.equal(resolveAdapterKind(false, HUB_PORT, true), 'capacitor');
  // Tauri still wins: its injected internals are unambiguous.
  assert.equal(resolveAdapterKind(true, HUB_PORT, true), 'tauri');
});

test('platform selector: the Capacitor singleton reports kind capacitor', () => {
  // The singleton exists for the shell and for tests; in this Node
  // context it is NOT selected (isNativePlatform() is false here), so
  // the app-level assertions above keep holding.
  assert.equal(capacitorAdapter.kind, 'capacitor');
});

test('platform selector: the desktop and hub singletons are exported with their kinds', () => {
  assert.equal(tauriAdapter.kind, 'tauri');
  // The hub client runs in a browser, so its kind is `web` (the
  // `PlatformKind` union has no `hub` member); the selector, not the
  // kind, is what routes it to the hub adapter.
  assert.equal(hubAdapter.kind, 'web');
});
