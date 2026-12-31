// V7b «Anfitrión dormido»: la MAC aprendida junto al enlace, la
// oferta de despertar solo en su estado exacto y la espera que
// sondea hasta el veredicto. El envío del paquete en sí es del Rust
// (sus tests viven en commands.rs); aquí se pinea todo lo que el
// frontend decide: aprender sin olvidar, no ofrecer sin MAC ni
// contra un rechazo, y no sondear eternamente.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKEND_WAKE_MAC_STORAGE_KEY,
  BackendError,
  clearBackendUrl,
  clearBackendWakeMac,
  createBackendClient,
  readBackendWakeMac,
  saveBackendUrl,
  saveBackendWakeMac,
  type BackendLibraryStatus
} from '../src/platform/backend.ts';
import {
  attemptHostWake,
  classifyProbeError,
  pollUntilHostAwake,
  shouldOfferWake,
  type HostWakeBridge
} from '../src/platform/hostWake.ts';

function fakeStorage(initial: Record<string, string> = {}): {
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  map: Map<string, string>;
} {
  const map = new Map(Object.entries(initial));
  return {
    map,
    storage: {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        map.set(key, value);
      },
      removeItem: (key) => {
        map.delete(key);
      }
    }
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

const HOST_URL = 'http://pc-home:8000';
const LEARNED_MAC = 'aa:bb:cc:dd:ee:ff';

function statusBody(wakeMac: unknown): Record<string, unknown> {
  return {
    library_root: '/home/user/CrossedArts/library',
    watching: true,
    last_scan_at: null,
    last_scan: null,
    last_error: null,
    wake_mac: wakeMac
  };
}

const awakeStatus: BackendLibraryStatus = {
  libraryRoot: '/home/user/CrossedArts/library',
  watching: true,
  lastScanAt: null,
  lastScan: null,
  lastError: null,
  wakeMac: LEARNED_MAC
};

const instantSleep = async (): Promise<void> => {};

test('wake mac: storage round-trip, and blank counts as not learned', () => {
  const { storage, map } = fakeStorage();
  assert.equal(readBackendWakeMac(storage), null);

  saveBackendWakeMac(LEARNED_MAC, storage);
  assert.equal(map.get(BACKEND_WAKE_MAC_STORAGE_KEY), LEARNED_MAC);
  assert.equal(readBackendWakeMac(storage), LEARNED_MAC);

  saveBackendWakeMac('  ', storage);
  assert.equal(readBackendWakeMac(storage), null);

  saveBackendWakeMac(LEARNED_MAC, storage);
  clearBackendWakeMac(storage);
  assert.equal(readBackendWakeMac(storage), null);
});

test('wake mac: changing the link URL discards the learned MAC; re-saving the same URL keeps it', () => {
  const { storage } = fakeStorage();
  saveBackendUrl(HOST_URL, storage);
  saveBackendWakeMac(LEARNED_MAC, storage);

  // Guardar la misma URL (p. ej. solo cambia el token) no olvida nada.
  saveBackendUrl(HOST_URL, storage);
  assert.equal(readBackendWakeMac(storage), LEARNED_MAC);

  // Otro anfitrión: la MAC aprendida era del anterior y se descarta.
  saveBackendUrl('http://otro-pc:8000', storage);
  assert.equal(readBackendWakeMac(storage), null);

  // Sin enlace, tampoco queda MAC huérfana.
  saveBackendWakeMac(LEARNED_MAC, storage);
  clearBackendUrl(storage);
  assert.equal(readBackendWakeMac(storage), null);
});

test('wake mac: getStatus parses wake_mac (string, null and absent)', async () => {
  const withMac = createBackendClient(HOST_URL, (async () => jsonResponse(statusBody(LEARNED_MAC))) as typeof fetch);
  assert.equal((await withMac.getStatus()).wakeMac, LEARNED_MAC);

  const withNull = createBackendClient(HOST_URL, (async () => jsonResponse(statusBody(null))) as typeof fetch);
  assert.equal((await withNull.getStatus()).wakeMac, null);

  const absentBody = statusBody(null);
  delete absentBody.wake_mac;
  const absent = createBackendClient(HOST_URL, (async () => jsonResponse(absentBody)) as typeof fetch);
  assert.equal((await absent.getStatus()).wakeMac, null);
});

test('wake mac: the configured client learns it from a status, and never unlearns it', async () => {
  const { storage, map } = fakeStorage();
  saveBackendUrl(HOST_URL, storage);

  let responder: () => Promise<Response> = async () => jsonResponse(statusBody(LEARNED_MAC));
  const fetchFn = (async () => responder()) as typeof fetch;
  const client = createBackendClient(HOST_URL, fetchFn, null, storage);

  await client.getStatus();
  assert.equal(map.get(BACKEND_WAKE_MAC_STORAGE_KEY), LEARNED_MAC);
  assert.equal(readBackendWakeMac(storage), LEARNED_MAC);

  // Un estado posterior sin MAC (el anfitrión ya no la determina) no
  // borra la aprendida.
  responder = async () => jsonResponse(statusBody(null));
  await client.getStatus();
  assert.equal(readBackendWakeMac(storage), LEARNED_MAC);

  // Ni un sondeo fallido: el anfitrión dormido no puede desenseñar
  // su MAC.
  responder = async () => {
    throw new Error('host unreachable');
  };
  await assert.rejects(client.getStatus());
  assert.equal(readBackendWakeMac(storage), LEARNED_MAC);
});

test('wake mac: a client for another URL does not learn into this link', async () => {
  const { storage } = fakeStorage();
  saveBackendUrl(HOST_URL, storage);
  const stranger = createBackendClient(
    'http://otro-pc:8000',
    (async () => jsonResponse(statusBody('00:11:22:33:44:55'))) as typeof fetch,
    null,
    storage
  );
  await stranger.getStatus();
  assert.equal(readBackendWakeMac(storage), null);
});

test('wake offer: only unreachable + learned MAC offers; a device rejection is not sleep', () => {
  const rejection = new BackendError('no', { status: 401, code: 'DEVICE_TOKEN_REVOKED' });
  const down = new BackendError('Network error', { status: null });

  assert.equal(classifyProbeError(rejection), 'rejected');
  assert.equal(classifyProbeError(down), 'unreachable');
  assert.equal(classifyProbeError(new Error('boom')), 'unreachable');

  assert.equal(shouldOfferWake('unreachable', LEARNED_MAC), true);
  assert.equal(shouldOfferWake('unreachable', null), false);
  assert.equal(shouldOfferWake('rejected', LEARNED_MAC), false);
  assert.equal(shouldOfferWake('connected', LEARNED_MAC), false);
});

test('wake attempt: no bridge is unsupported (and sends nothing); a bridge sends the MAC', async () => {
  assert.equal(await attemptHostWake(undefined, LEARNED_MAC), 'unsupported');

  const sent: string[] = [];
  const bridge: HostWakeBridge = {
    wakeHost: async (mac) => {
      sent.push(mac);
    }
  };
  assert.equal(await attemptHostWake(bridge, LEARNED_MAC), 'sent');
  assert.deepEqual(sent, [LEARNED_MAC]);

  const broken: HostWakeBridge = {
    wakeHost: async () => {
      throw new Error('socket failed');
    }
  };
  await assert.rejects(attemptHostWake(broken, LEARNED_MAC));
});

test('wake poll: stops as soon as the host answers', async () => {
  let probes = 0;
  const result = await pollUntilHostAwake(
    async () => {
      probes += 1;
      if (probes < 3) throw new BackendError('Network error', { status: null });
      return awakeStatus;
    },
    { intervalMs: 10, timeoutMs: 1_000, sleep: instantSleep }
  );
  assert.equal(result, 'awake');
  assert.equal(probes, 3);
});

test('wake poll: gives up at the timeout instead of polling forever', async () => {
  let probes = 0;
  const result = await pollUntilHostAwake(
    async () => {
      probes += 1;
      throw new BackendError('Network error', { status: null });
    },
    { intervalMs: 10, timeoutMs: 30, sleep: instantSleep }
  );
  assert.equal(result, 'timeout');
  assert.equal(probes, 3);
});

test('wake poll: a host that wakes rejecting this device is rejected, not still asleep', async () => {
  let probes = 0;
  const result = await pollUntilHostAwake(
    async () => {
      probes += 1;
      if (probes === 1) throw new BackendError('Network error', { status: null });
      throw new BackendError('no', { status: 401, code: 'DEVICE_TOKEN_INVALID' });
    },
    { intervalMs: 10, timeoutMs: 1_000, sleep: instantSleep }
  );
  assert.equal(result, 'rejected');
  assert.equal(probes, 2);
});

test('wake poll: cancellation wins over the wait and stops probing', async () => {
  let probes = 0;
  let cancelled = false;
  const result = await pollUntilHostAwake(
    async () => {
      probes += 1;
      throw new BackendError('Network error', { status: null });
    },
    {
      intervalMs: 10,
      timeoutMs: 1_000,
      sleep: async () => {
        cancelled = true;
      },
      isCancelled: () => cancelled
    }
  );
  assert.equal(result, 'cancelled');
  assert.equal(probes, 0);
});
