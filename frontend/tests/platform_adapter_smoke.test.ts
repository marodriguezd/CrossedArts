/**
 * Minimal smoke test for the platform seam (step 1 of the data
 * abstraction): the selector returns the web adapter, the hub URL is
 * null on web, and the revision accessors delegate to the bridge.
 * Contract tests for the adapters belong to the routing phase.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { dbBridge } from '../src/db/sqliteBridge.ts';
import { getPlatformAdapter, platformAdapter, webAdapter } from '../src/platform/index.ts';

test('platform adapter smoke: the selector returns the web adapter', () => {
  assert.equal(platformAdapter.kind, 'web');
  assert.equal(getPlatformAdapter(), platformAdapter);
  assert.equal(getPlatformAdapter(), webAdapter);
});

test('platform adapter smoke: the hub URL is null on web', async () => {
  assert.equal(await platformAdapter.getHubLanUrl(), null);
});

test('platform adapter smoke: directory pick is unsupported outside a browser', () => {
  assert.equal(platformAdapter.supportsDirectoryPick(), false);
});

test('platform adapter smoke: revisions delegate to the bridge', () => {
  assert.equal(platformAdapter.getRevision(), dbBridge.getRevision());
  assert.equal(platformAdapter.getDataRevision(), dbBridge.getDataRevision());
});

test('platform adapter smoke: getDatabase throws before open, as the bridge does', () => {
  assert.throws(() => platformAdapter.getDatabase());
});
