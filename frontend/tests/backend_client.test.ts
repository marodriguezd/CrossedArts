// Tests for the host-backend link (`src/platform/backend.ts`, V2b):
// the typed client of `/api/v1/library` (V1 status + V2a history,
// manual scan and loose import) and its localStorage configuration.
// The fetch and the storage are injected fakes throughout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  BACKEND_TOKEN_STORAGE_KEY,
  BACKEND_URL_STORAGE_KEY,
  BackendError,
  clearBackendToken,
  clearBackendUrl,
  createBackendClient,
  getConfiguredBackendClient,
  isBackendDeviceManagementLocalOnly,
  isBackendDeviceRejection,
  normalizeBackendUrl,
  readBackendToken,
  readBackendUrl,
  saveBackendToken,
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

test('backend device token: storage round-trip, trimmed, and empty counts as no token', () => {
  const { storage, map } = fakeStorage();
  assert.equal(readBackendToken(storage), null);

  saveBackendToken('  ca_dev_abc  ', storage);
  assert.equal(map.get(BACKEND_TOKEN_STORAGE_KEY), 'ca_dev_abc');
  assert.equal(readBackendToken(storage), 'ca_dev_abc');

  saveBackendToken('   ', storage);
  assert.equal(readBackendToken(storage), null);

  saveBackendToken('ca_dev_abc', storage);
  clearBackendToken(storage);
  assert.equal(readBackendToken(storage), null);
});

test('backend client: the device token travels as Bearer when present, and only then', async () => {
  const seenAuth: (string | null)[] = [];
  const fetchFn = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seenAuth.push(new Headers(init?.headers).get('authorization'));
    return jsonResponse({
      library_root: '/lib',
      watching: false,
      last_scan_at: null,
      last_scan: null,
      last_error: null
    });
  }) as typeof fetch;

  await createBackendClient('http://127.0.0.1:8000', fetchFn).getStatus();
  await createBackendClient('http://127.0.0.1:8000', fetchFn, 'ca_dev_xyz').getStatus();
  assert.deepEqual(seenAuth, [null, 'Bearer ca_dev_xyz']);
});

test('backend client: the configured client carries the stored device token', async () => {
  let auth: string | null = null;
  const fetchFn = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    auth = new Headers(init?.headers).get('authorization');
    return jsonResponse({
      library_root: '/lib',
      watching: true,
      last_scan_at: null,
      last_scan: null,
      last_error: null
    });
  }) as typeof fetch;
  const { storage } = fakeStorage({
    [BACKEND_URL_STORAGE_KEY]: 'http://pc-home:8000',
    [BACKEND_TOKEN_STORAGE_KEY]: 'ca_dev_stored'
  });

  const client = getConfiguredBackendClient(fetchFn, storage);
  assert.ok(client);
  await client.getStatus();
  assert.equal(auth, 'Bearer ca_dev_stored');
});

test('backend devices: listDevices parses the management list (never a token field)', async () => {
  const seen: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL) => {
    seen.push(String(input));
    return jsonResponse([
      {
        id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
        name: 'iPad de Clara',
        created_at: '2026-12-30T18:02:11+00:00',
        last_used_at: '2026-12-31T05:58:40+00:00',
        revoked_at: null
      },
      {
        id: '9b2f4b0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b',
        name: 'Portátil viejo',
        created_at: '2026-12-28T09:14:03+00:00',
        last_used_at: null,
        revoked_at: '2026-12-30T10:05:19+00:00'
      }
    ]);
  }) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  const devices = await client.listDevices();
  assert.deepEqual(seen, ['http://127.0.0.1:8000/api/v1/devices']);
  assert.equal(devices.length, 2);
  assert.equal(devices[0].name, 'iPad de Clara');
  assert.equal(devices[0].lastUsedAt, '2026-12-31T05:58:40+00:00');
  assert.equal(devices[0].revokedAt, null);
  assert.equal(devices[1].revokedAt, '2026-12-30T10:05:19+00:00');
  assert.equal('token' in devices[0], false);
});

test('backend devices: createDevice POSTs the name and parses the FLAT created shape (token at top level)', async () => {
  let method: string | undefined;
  let body: unknown;
  const fetchFn = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    method = init?.method;
    body = JSON.parse(String(init?.body));
    return jsonResponse(
      {
        id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
        name: 'Tablet del salón',
        created_at: '2026-12-31T06:30:00+00:00',
        last_used_at: null,
        revoked_at: null,
        token: 'ca_dev_secret'
      },
      201
    );
  }) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  const created = await client.createDevice('Tablet del salón');
  assert.equal(method, 'POST');
  assert.deepEqual(body, { name: 'Tablet del salón' });
  // La forma de V3a es plana: el token cuelga de la respuesta, no de un
  // objeto `device` anidado. Si el backend lo anidara, esto daría ''.
  assert.equal(created.token, 'ca_dev_secret');
  assert.equal(created.name, 'Tablet del salón');
  assert.equal(created.revokedAt, null);
});

test('backend devices: revokeDevice DELETEs by id and parses the revoked row', async () => {
  let url: string | undefined;
  let method: string | undefined;
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    url = String(input);
    method = init?.method;
    return jsonResponse({
      id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
      name: 'iPad de Clara',
      created_at: '2026-12-30T18:02:11+00:00',
      last_used_at: '2026-12-31T05:58:40+00:00',
      revoked_at: '2026-12-31T06:35:00+00:00'
    });
  }) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  const revoked = await client.revokeDevice('3fa85f64-5717-4562-b3fc-2c963f66afa6');
  assert.equal(url, 'http://127.0.0.1:8000/api/v1/devices/3fa85f64-5717-4562-b3fc-2c963f66afa6');
  assert.equal(method, 'DELETE');
  assert.equal(revoked.revokedAt, '2026-12-31T06:35:00+00:00');
});

test('backend devices: the guard verdicts classify as device rejection / management local-only', async () => {
  const failing = (body: unknown, status: number) => (async () => jsonResponse(body, status)) as typeof fetch;

  const revokedClient = createBackendClient(
    'http://192.168.1.50:8000',
    failing({ detail: { error: { code: 'DEVICE_TOKEN_REVOKED', message: 'revocado' } } }, 401),
    'ca_dev_old'
  );
  await assert.rejects(revokedClient.getStatus(), (err: unknown) => {
    assert.ok(isBackendDeviceRejection(err));
    assert.equal(isBackendDeviceManagementLocalOnly(err), false);
    return true;
  });

  const invalidClient = createBackendClient(
    'http://192.168.1.50:8000',
    failing({ detail: { error: { code: 'DEVICE_TOKEN_INVALID', message: 'invalido' } } }, 401),
    'ca_dev_wrong'
  );
  await assert.rejects(invalidClient.getStatus(), (err: unknown) => {
    assert.ok(isBackendDeviceRejection(err));
    return true;
  });

  const lanClient = createBackendClient(
    'http://192.168.1.50:8000',
    failing({ detail: { error: { code: 'DEVICE_MANAGEMENT_LOCAL_ONLY', message: 'solo anfitrion' } } }, 403)
  );
  await assert.rejects(lanClient.listDevices(), (err: unknown) => {
    assert.ok(isBackendDeviceManagementLocalOnly(err));
    assert.equal(isBackendDeviceRejection(err), false);
    return true;
  });

  // Un 401 ajeno a los tokens de dispositivo NO es un rechazo de dispositivo.
  const otherClient = createBackendClient(
    'http://192.168.1.50:8000',
    failing({ detail: { error: { code: 'UNAUTHORIZED', message: 'no' } } }, 401)
  );
  await assert.rejects(otherClient.getStatus(), (err: unknown) => {
    assert.equal(isBackendDeviceRejection(err), false);
    return true;
  });
});

test('backend devices wiring: Settings carries the token field and the devices block; the import view names a rejection', () => {
  // Las vistas (.tsx) no son importables en el runner; los pines son de
  // fuente, como los demás pines de cableado del enlace (V2b).
  const section = readFileSync(new URL('../src/components/settings/BackendSection.tsx', import.meta.url), 'utf8');
  assert.ok(section.includes('id="backend-device-token"'), 'Ajustes debe ofrecer el campo de token del dispositivo');
  assert.ok(section.includes('readBackendToken()'), 'El campo se siembra del token guardado');
  assert.ok(section.includes('saveBackendToken(token)'), 'Guardar el enlace guarda también el token');
  assert.ok(section.includes('clearBackendToken()'), 'Quitar el enlace quita también el token');
  assert.ok(
    section.includes('isBackendDeviceRejection(err)'),
    'El estado del enlace distingue el rechazo del dispositivo'
  );
  assert.ok(
    section.includes('<BackendDevicesSection client={devicesClient} />'),
    'El bloque de dispositivos cuelga del enlace guardado'
  );

  const view = readFileSync(new URL('../src/pages/LibraryImport.tsx', import.meta.url), 'utf8');
  assert.ok(
    view.includes('isBackendDeviceRejection(err)'),
    'La sección de importación distingue el rechazo del dispositivo'
  );
  assert.ok(view.includes("t('backendImport.deviceRejected')"), 'El rechazo se presenta con su texto localizado');

  const devices = readFileSync(
    new URL('../src/components/settings/BackendDevicesSection.tsx', import.meta.url),
    'utf8'
  );
  assert.ok(
    devices.includes('isBackendDeviceManagementLocalOnly(err)'),
    'La gestión distingue el 403 de solo-anfitrión'
  );
  assert.ok(devices.includes('setIssued(null)'), 'Al salir del panel, el token en claro desaparece del estado');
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

test('backend section wiring: the default client factory is a stable module constant, never an inline arrow', () => {
  // La vista (.tsx) no es importable en el runner; el pin es de fuente,
  // como los demás pines de cableado del enlace. La fábrica por defecto
  // alimenta el useCallback del sondeo y el useMemo del cliente de
  // dispositivos: si su identidad cambiara en cada render (una flecha
  // inline en el valor por defecto), ambos efectos se re-dispararían
  // tras cada setStatus y el sondeo al backend sería un bucle sin fin
  // (crítica fresca de V3b, HIGH-1).
  const section = readFileSync(new URL('../src/components/settings/BackendSection.tsx', import.meta.url), 'utf8');
  assert.ok(
    section.includes('const defaultCreateClient'),
    'La fábrica por defecto debe declararse como constante de módulo'
  );
  assert.ok(
    section.includes('createClient = defaultCreateClient'),
    'El valor por defecto de la prop debe ser esa constante estable'
  );
  assert.ok(
    !section.includes('createClient = (baseUrl'),
    'La flecha inline como valor por defecto no puede volver: su identidad cambia en cada render'
  );
});

test('backend client: downloadDuplicate returns the raw package bytes, with the device token', async () => {
  const pkg = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
  const seen: { url: string; auth: string | null }[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({
      url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      auth: new Headers(init?.headers).get('authorization')
    });
    return new Response(pkg, { status: 200, headers: { 'Content-Type': 'application/zip' } });
  }) as typeof fetch;

  const bytes = await createBackendClient('http://127.0.0.1:8000', fetchFn, 'ca_dev_pkg').downloadDuplicate();
  assert.deepEqual(bytes, pkg);
  assert.deepEqual(seen, [{ url: 'http://127.0.0.1:8000/api/v1/library/duplicate', auth: 'Bearer ca_dev_pkg' }]);
});

test('backend client: downloadDuplicate surfaces the guard verdict as a classifiable BackendError', async () => {
  const fetchFn = (async () =>
    jsonResponse(
      { detail: { error: { code: 'DEVICE_TOKEN_REVOKED', message: 'Device token revoked.' } } },
      401
    )) as typeof fetch;
  await assert.rejects(
    () => createBackendClient('http://127.0.0.1:8000', fetchFn, 'ca_dev_old').downloadDuplicate(),
    (err: unknown) => err instanceof BackendError && isBackendDeviceRejection(err)
  );
});
