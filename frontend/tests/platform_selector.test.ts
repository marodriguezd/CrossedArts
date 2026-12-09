/**
 * Tests for the platform selector (`frontend/src/platform/index.ts`):
 * Tauri wins, then the hub port, then the web. The decision is pure
 * (`resolveAdapterKind`) so the three environments are covered without
 * reloading the module with a faked `window`.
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
  resolveAdapterKind,
  tauriAdapter
} from '../src/platform/index.ts';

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
});

test('platform selector: the desktop and hub singletons are exported with their kinds', () => {
  assert.equal(tauriAdapter.kind, 'tauri');
  // The hub client runs in a browser, so its kind is `web` (the
  // `PlatformKind` union has no `hub` member); the selector, not the
  // kind, is what routes it to the hub adapter.
  assert.equal(hubAdapter.kind, 'web');
});
