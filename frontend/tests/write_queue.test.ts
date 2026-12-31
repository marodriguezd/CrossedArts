// Tests for the write queue (`src/platform/writeQueue.ts`, V6b): the
// persistent local queue where a device's progress marks wait while
// the host is away, and their merge through `/api/v1/sync/writes`
// (V6a) when the link returns. The store and the client are fakes
// throughout; the client's fetch is not involved (the queue speaks
// to the typed BackendClient surface).
import test from 'node:test';
import assert from 'node:assert/strict';

import type { BackendClient, BackendProgressWrite, BackendWriteVerdict } from '../src/platform/backend.ts';
import {
  WRITE_QUEUE_MAX,
  createMemoryWriteQueueStore,
  enqueueProgressWrite,
  flushConfiguredWriteQueue,
  flushWriteQueue,
  lastWriteFlush,
  loadWriteQueueStatus
} from '../src/platform/writeQueue.ts';

function write(mediaAssetId: string, position: number, updatedAt = '2026-12-31T09:00:00.000Z'): BackendProgressWrite {
  return { kind: 'progress', mediaAssetId, position, duration: 120, updatedAt, deviceName: null };
}

function verdict(mediaAssetId: string, kind: BackendWriteVerdict['verdict']): BackendWriteVerdict {
  return { mediaAssetId, kind: 'progress', deviceName: null, verdict: kind };
}

/** A promise the test resolves by hand: the host's answer, held back
 * while the queue's callers pile up around it. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Let every already-scheduled microtask run, so an in-flight flush
 * has reached its (deferred) sync before the test moves on. */
function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** A client whose only live method is syncWrites; every other method
 * rejects as unused, like the story fakes. */
function fakeClient(sync: (writes: readonly BackendProgressWrite[]) => Promise<BackendWriteVerdict[]>): BackendClient {
  const unused = () => Promise.reject(new Error('not used in this test'));
  return {
    baseUrl: 'http://127.0.0.1:8000',
    getStatus: unused,
    getScans: unused,
    scanNow: unused,
    importFiles: unused,
    listDevices: unused,
    createDevice: unused,
    revokeDevice: unused,
    downloadDuplicate: unused,
    getPlaybackPlan: unused,
    createPlaybackTicket: unused,
    reportMediaProgress: unused,
    uploadToInbox: unused,
    listInbox: unused,
    acceptInboxItem: unused,
    discardInboxItem: unused,
    syncWrites: sync
  } as BackendClient;
}

test('write queue: enqueue persists in FIFO order and the status counts it', async () => {
  const store = createMemoryWriteQueueStore();
  await enqueueProgressWrite(store, write('asset-1', 10));
  const status = await enqueueProgressWrite(store, write('asset-2', 20));
  assert.equal(status.pending, 2);
  assert.equal(status.dropped, 0);

  const record = await store.load();
  assert.deepEqual(
    record.writes.map((queued) => queued.mediaAssetId),
    ['asset-1', 'asset-2']
  );
  assert.deepEqual(await loadWriteQueueStatus(store), { pending: 2, dropped: 0, persistent: false });
});

test('write queue: a newer mark for the same asset compacts the waiting one', async () => {
  const store = createMemoryWriteQueueStore();
  await enqueueProgressWrite(store, write('asset-1', 10, '2026-12-31T09:00:00.000Z'));
  await enqueueProgressWrite(store, write('asset-2', 20));
  const status = await enqueueProgressWrite(store, write('asset-1', 55, '2026-12-31T09:05:00.000Z'));
  assert.equal(status.pending, 2);

  const record = await store.load();
  const forAsset1 = record.writes.filter((queued) => queued.mediaAssetId === 'asset-1');
  assert.equal(forAsset1.length, 1);
  assert.equal(forAsset1[0].position, 55);
});

test('write queue: past the cap the oldest are dropped and the drop is counted', async () => {
  const store = createMemoryWriteQueueStore();
  for (let i = 0; i < WRITE_QUEUE_MAX + 3; i += 1) {
    await enqueueProgressWrite(store, write(`asset-${i}`, i));
  }
  const status = await loadWriteQueueStatus(store);
  assert.equal(status.pending, WRITE_QUEUE_MAX);
  assert.equal(status.dropped, 3);
  const record = await store.load();
  assert.equal(record.writes[0].mediaAssetId, 'asset-3');
});

test('write queue: flush sends FIFO, counts every verdict class and empties the queue', async () => {
  const store = createMemoryWriteQueueStore();
  await enqueueProgressWrite(store, write('asset-1', 10));
  await enqueueProgressWrite(store, write('asset-2', 20));
  await enqueueProgressWrite(store, write('asset-3', 30));
  await enqueueProgressWrite(store, write('asset-4', 40));

  const sentOrder: string[] = [];
  const client = fakeClient((writes) => {
    sentOrder.push(...writes.map((queued) => queued.mediaAssetId));
    return Promise.resolve([
      verdict('asset-1', 'applied'),
      verdict('asset-2', 'superseded'),
      verdict('asset-3', 'unknown_asset'),
      verdict('asset-4', 'rejected')
    ]);
  });

  const result = await flushWriteQueue(client, store);
  assert.deepEqual(sentOrder, ['asset-1', 'asset-2', 'asset-3', 'asset-4']);
  assert.deepEqual(
    {
      sent: result.sent,
      applied: result.applied,
      superseded: result.superseded,
      unknownAsset: result.unknownAsset,
      rejected: result.rejected,
      remaining: result.remaining
    },
    { sent: 4, applied: 1, superseded: 1, unknownAsset: 1, rejected: 1, remaining: 0 }
  );
  // unknown_asset leaves the queue too: it is counted, never retried forever.
  assert.equal((await store.load()).writes.length, 0);
  assert.equal(lastWriteFlush()?.sent, 4);
});

test('write queue: a failed flush leaves the queue intact for the next attempt', async () => {
  const store = createMemoryWriteQueueStore();
  await enqueueProgressWrite(store, write('asset-1', 10));
  await enqueueProgressWrite(store, write('asset-2', 20));

  const down = fakeClient(() => Promise.reject(new Error('host away')));
  await assert.rejects(flushWriteQueue(down, store));
  assert.equal((await store.load()).writes.length, 2);

  const back = fakeClient((writes) => Promise.resolve(writes.map((queued) => verdict(queued.mediaAssetId, 'applied'))));
  const result = await flushWriteQueue(back, store);
  assert.equal(result.applied, 2);
  assert.equal((await store.load()).writes.length, 0);
});

test('write queue: flushing an empty queue never calls the host', async () => {
  const store = createMemoryWriteQueueStore();
  let calls = 0;
  const client = fakeClient(() => {
    calls += 1;
    return Promise.resolve([]);
  });
  const result = await flushWriteQueue(client, store);
  assert.equal(calls, 0);
  assert.equal(result.sent, 0);
});

test('write queue: fewer verdicts than writes keeps the unanswered waiting', async () => {
  const store = createMemoryWriteQueueStore();
  await enqueueProgressWrite(store, write('asset-1', 10));
  await enqueueProgressWrite(store, write('asset-2', 20));
  const client = fakeClient(() => Promise.resolve([verdict('asset-1', 'applied')]));
  const result = await flushWriteQueue(client, store);
  assert.equal(result.remaining, 1);
  assert.deepEqual(
    (await store.load()).writes.map((queued) => queued.mediaAssetId),
    ['asset-2']
  );
});

test('write queue: two overlapping flushes send each write exactly once', async () => {
  const store = createMemoryWriteQueueStore();
  await enqueueProgressWrite(store, write('asset-1', 10));
  await enqueueProgressWrite(store, write('asset-2', 20));

  const gate = deferred<BackendWriteVerdict[]>();
  let syncCalls = 0;
  const sentBatches: string[][] = [];
  const client = fakeClient((writes) => {
    syncCalls += 1;
    sentBatches.push(writes.map((queued) => queued.mediaAssetId));
    return gate.promise;
  });

  const first = flushWriteQueue(client, store);
  const second = flushWriteQueue(client, store);
  await tick();
  // The first flush is parked on the host's answer and the second
  // has NOT reached the host: mutations are serialized, so it waits
  // its turn on the module chain instead of loading the same record.
  assert.equal(syncCalls, 1);

  gate.resolve([verdict('asset-1', 'applied'), verdict('asset-2', 'applied')]);
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(syncCalls, 1);
  assert.deepEqual(sentBatches, [['asset-1', 'asset-2']]);
  assert.equal(firstResult.sent, 2);
  // The second flush reloaded after the first saved and found an
  // empty queue: nothing travelled twice.
  assert.equal(secondResult.sent, 0);
  assert.equal((await store.load()).writes.length, 0);
});

test('write queue: an enqueue landing during an in-flight flush survives and ships on the next one', async () => {
  const store = createMemoryWriteQueueStore();
  await enqueueProgressWrite(store, write('asset-1', 10));

  const gate = deferred<BackendWriteVerdict[]>();
  const sentBatches: string[][] = [];
  const client = fakeClient((writes) => {
    sentBatches.push(writes.map((queued) => queued.mediaAssetId));
    if (sentBatches.length === 1) return gate.promise;
    return Promise.resolve(writes.map((queued) => verdict(queued.mediaAssetId, 'applied')));
  });

  const flushing = flushWriteQueue(client, store);
  await tick();
  // The direct POST fails while the flush is still waiting on the
  // host: the fresh mark enqueues BEHIND the flush instead of racing
  // its load→save and being overwritten by the flush's remainder.
  const enqueued = enqueueProgressWrite(store, write('asset-2', 20));
  gate.resolve([verdict('asset-1', 'applied')]);
  await flushing;
  const status = await enqueued;
  assert.equal(status.pending, 1);
  assert.deepEqual(
    (await store.load()).writes.map((queued) => queued.mediaAssetId),
    ['asset-2']
  );

  const second = await flushWriteQueue(client, store);
  assert.equal(second.applied, 1);
  assert.deepEqual(sentBatches, [['asset-1'], ['asset-2']]);
  assert.equal((await store.load()).writes.length, 0);
});

test('write queue: flushConfiguredWriteQueue without a link is a silent no-op', async () => {
  const store = createMemoryWriteQueueStore();
  await enqueueProgressWrite(store, write('asset-1', 10));
  // The test environment has no localStorage link configured.
  const result = await flushConfiguredWriteQueue(store);
  assert.equal(result, null);
  assert.equal((await store.load()).writes.length, 1);
});
