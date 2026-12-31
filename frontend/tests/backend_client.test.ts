// Tests for the host-backend link (`src/platform/backend.ts`, V2b):
// the typed client of `/api/v1/library` (V1 status + V2a history,
// manual scan and loose import) and its localStorage configuration.
// The fetch and the storage are injected fakes throughout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  BACKEND_URL_STORAGE_KEY,
  BackendError,
  clearBackendUrl,
  createBackendClient,
  getConfiguredBackendClient,
  normalizeBackendUrl,
  readBackendUrl,
  saveBackendUrl
} from '../src/platform/backend.ts';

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

test('backend url: normalization matches the hub rules (bare origin, http/https)', () => {
  assert.equal(normalizeBackendUrl('127.0.0.1:8000'), 'http://127.0.0.1:8000');
  assert.equal(normalizeBackendUrl('  http://127.0.0.1:8000/  '), 'http://127.0.0.1:8000');
  // A pasted path is dropped: the API hangs off the origin.
  assert.equal(normalizeBackendUrl('http://pc-home:8000/api/v1'), 'http://pc-home:8000');
  assert.equal(normalizeBackendUrl(''), null);
  assert.equal(normalizeBackendUrl('ftp://pc-home:8000'), null);
});

test('backend url: storage round-trip, and a stored value that no longer parses counts as unlinked', () => {
  const { storage, map } = fakeStorage();
  assert.equal(readBackendUrl(storage), null);

  saveBackendUrl('http://127.0.0.1:8000', storage);
  assert.equal(map.get(BACKEND_URL_STORAGE_KEY), 'http://127.0.0.1:8000');
  assert.equal(readBackendUrl(storage), 'http://127.0.0.1:8000');

  map.set(BACKEND_URL_STORAGE_KEY, '::::');
  assert.equal(readBackendUrl(storage), null);

  saveBackendUrl('http://127.0.0.1:8000', storage);
  clearBackendUrl(storage);
  assert.equal(readBackendUrl(storage), null);
});

test('backend client: without a configured URL no call is attempted', async () => {
  let calls = 0;
  const fetchFn = (async () => {
    calls += 1;
    return jsonResponse({});
  }) as typeof fetch;
  const { storage } = fakeStorage();

  const client = getConfiguredBackendClient(fetchFn, storage);
  assert.equal(client, null);
  assert.equal(calls, 0);
});

test('backend client: getStatus parses the V1 status shape (origin on last_scan, no already_known)', async () => {
  const seen: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL) => {
    seen.push(String(input));
    return jsonResponse({
      library_root: '/home/user/CrossedArts/library',
      watching: true,
      last_scan_at: '2026-12-31T04:30:00+00:00',
      last_scan: {
        discovered: 12,
        created: 3,
        updated: 1,
        errors: ['roto.pdf: sin paginas'],
        warnings: [],
        origin: 'watcher'
      },
      last_error: null
    });
  }) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  const status = await client.getStatus();
  assert.deepEqual(seen, ['http://127.0.0.1:8000/api/v1/library/status']);
  assert.equal(status.libraryRoot, '/home/user/CrossedArts/library');
  assert.equal(status.watching, true);
  assert.equal(status.lastScanAt, '2026-12-31T04:30:00+00:00');
  assert.equal(status.lastScan?.created, 3);
  assert.equal(status.lastScan?.origin, 'watcher');
  assert.deepEqual(status.lastScan?.errors, ['roto.pdf: sin paginas']);
  assert.equal(status.lastError, null);
});

test('backend client: getScans parses the history newest-first, with failed passes as error entries', async () => {
  const fetchFn = (async () =>
    jsonResponse([
      {
        scanned_at: '2026-12-31T04:31:00+00:00',
        origin: 'import',
        scan: { discovered: 4, created: 0, updated: 0, already_known: 4, errors: [], warnings: [] },
        error: null
      },
      {
        scanned_at: '2026-12-31T04:30:00+00:00',
        origin: 'manual',
        scan: null,
        error: 'boom'
      }
    ])) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  const scans = await client.getScans();
  assert.equal(scans.length, 2);
  assert.equal(scans[0].origin, 'import');
  assert.equal(scans[0].scan?.alreadyKnown, 4);
  assert.equal(scans[1].scan, null);
  assert.equal(scans[1].error, 'boom');
});

test('backend client: scanNow POSTs and parses the summary', async () => {
  let method: string | undefined;
  const fetchFn = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    method = init?.method;
    return jsonResponse({ discovered: 2, created: 2, updated: 0, already_known: 0, errors: [], warnings: ['w'] });
  }) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  const summary = await client.scanNow();
  assert.equal(method, 'POST');
  assert.equal(summary.created, 2);
  assert.deepEqual(summary.warnings, ['w']);
});

test('backend client: importFiles sends multipart folder + files and parses the verdict', async () => {
  let body: unknown;
  let contentType: string | null = 'unset';
  const fetchFn = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    body = init?.body;
    contentType = new Headers(init?.headers).get('content-type');
    return jsonResponse(
      {
        folder: 'Suelto · tema',
        landed: ['tema.mp4', 'tema (2).mp4'],
        scan: { discovered: 2, created: 1, updated: 0, already_known: 1, errors: [], warnings: [] },
        scan_error: null
      },
      201
    );
  }) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  const files = [new File(['a'], 'tema.mp4'), new File(['b'], 'tema.mp4')];
  const result = await client.importFiles(files, 'Suelto · tema');

  assert.ok(body instanceof FormData);
  const form = body as FormData;
  assert.equal(form.get('folder'), 'Suelto · tema');
  assert.equal(form.getAll('files').length, 2);
  // The client must not pin a Content-Type: the browser sets the boundary.
  assert.equal(contentType, null);
  assert.deepEqual(result.landed, ['tema.mp4', 'tema (2).mp4']);
  assert.equal(result.scan?.created, 1);
  assert.equal(result.scanError, null);
});

test('backend client: a failed import pass keeps landed files and surfaces scan_error', async () => {
  const fetchFn = (async () =>
    jsonResponse({ folder: 'Sueltos', landed: ['x.pdf'], scan: null, scan_error: 'disco lleno' }, 201)) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  const result = await client.importFiles([new File(['x'], 'x.pdf')], 'Sueltos');
  assert.deepEqual(result.landed, ['x.pdf']);
  assert.equal(result.scan, null);
  assert.equal(result.scanError, 'disco lleno');
});

test('backend client: HTTP errors carry the unified error body (code + message)', async () => {
  const fetchFn = (async () =>
    jsonResponse({ detail: { error: { code: 'SCAN_FAILED', message: 'La pasada fallo' } } }, 500)) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  await assert.rejects(client.scanNow(), (err: unknown) => {
    assert.ok(err instanceof BackendError);
    assert.equal(err.status, 500);
    assert.equal(err.code, 'SCAN_FAILED');
    assert.equal(err.message, 'La pasada fallo');
    return true;
  });
});

test('backend client: a network failure becomes a BackendError without status', async () => {
  const fetchFn = (async () => {
    throw new TypeError('Failed to fetch');
  }) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  await assert.rejects(client.getStatus(), (err: unknown) => {
    assert.ok(err instanceof BackendError);
    assert.equal(err.status, null);
    assert.equal(err.code, null);
    return true;
  });
});

test('backend client: an unknown pass origin parses to null, never disguised as another origin', async () => {
  const fetchFn = (async () =>
    jsonResponse([
      {
        scanned_at: '2026-12-31T04:32:00+00:00',
        origin: 'cron',
        scan: { discovered: 1, created: 0, updated: 0, already_known: 1, errors: [], warnings: [] },
        error: null
      },
      {
        scanned_at: '2026-12-31T04:31:00+00:00',
        scan: null,
        error: 'boom'
      }
    ])) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  const scans = await client.getScans();
  assert.equal(scans.length, 2);
  // Ni un origen futuro («cron») ni uno ausente se etiquetan como «watcher»:
  // la vista los presenta con su etiqueta genérica de desconocido.
  assert.equal(scans[0].origin, null);
  assert.equal(scans[1].origin, null);
});

test('backend link wiring: the Library entry to the import section exists only while a backend URL is saved', () => {
  // La vista (.tsx) no es importable en el runner; el pin es de fuente,
  // como los demás pines de cableado del shell (polish_pass 35.9).
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.ok(
    app.includes("onOpenBackendImport={readBackendUrl() ? () => handleNavigateTab('import') : undefined}"),
    'App debe ofrecer la acción de importar solo con enlace (readBackendUrl con URL)'
  );
});

test('backend link wiring: a successful manual scan shows its returned summary as the verdict', () => {
  const view = readFileSync(new URL('../src/pages/LibraryImport.tsx', import.meta.url), 'utf8');
  assert.ok(
    view.includes('const summary = await client.scanNow();'),
    'El escaneo manual debe quedarse con el resumen devuelto'
  );
  assert.ok(
    view.includes("setScanFeedback({ type: 'success', summary })"),
    'El resumen debe fijarse como feedback de éxito (la variante success no puede quedar inalcanzable)'
  );
  assert.ok(view.includes("t('backendImport.scanDone')"), 'El veredicto lleva su rótulo localizado');
});
