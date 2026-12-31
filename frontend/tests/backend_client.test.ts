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
  isBackendStreamBusy,
  nextPlaybackRung,
  normalizeBackendUrl,
  playbackRungBusy,
  readBackendToken,
  readBackendUrl,
  recommendedPlaybackRung,
  saveBackendToken,
  saveBackendUrl,
  type BackendPlaybackPlan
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

const PLAYBACK_PLAN_BODY = {
  asset: {
    id: 'asset-1',
    resource_id: 'course-1',
    lesson_id: 'les-1',
    media_type: 'video',
    file_name: 'lesson-1.mkv',
    file_size: 456789,
    mime_type: 'video/x-matroska'
  },
  probe: { container: 'matroska,webm', video_codec: 'h264', audio_codec: 'aac', duration_seconds: 754.2 },
  probe_unavailable_reason: null,
  rungs: [
    { via: 'serve', available: true, recommended: false },
    { via: 'remux', available: true, recommended: true },
    { via: 'transcode', available: true, recommended: false }
  ],
  active_streams: { piped: 1, transcodes: 0 }
};

test('backend playback: getPlaybackPlan parses the V5a plan shape (asset, probe, rungs, occupancy)', async () => {
  const seen: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL) => {
    seen.push(String(input));
    return jsonResponse(PLAYBACK_PLAN_BODY);
  }) as typeof fetch;

  const client = createBackendClient('http://192.168.1.50:8000', fetchFn, 'ca_dev_tv');
  const plan = await client.getPlaybackPlan('asset-1');
  assert.deepEqual(seen, ['http://192.168.1.50:8000/api/v1/media/asset-1/playback']);
  assert.equal(plan.asset.fileName, 'lesson-1.mkv');
  assert.equal(plan.asset.lessonId, 'les-1');
  assert.equal(plan.probe?.container, 'matroska,webm');
  assert.equal(plan.probe?.videoCodec, 'h264');
  assert.equal(plan.probe?.durationSeconds, 754.2);
  assert.equal(plan.probeUnavailableReason, null);
  assert.deepEqual(
    plan.rungs.map((rung) => rung.via),
    ['serve', 'remux', 'transcode']
  );
  assert.equal(plan.rungs[1].recommended, true);
  assert.deepEqual(plan.activeStreams, { piped: 1, transcodes: 0 });
});

test('backend playback: a plan without a probe keeps the reason and drops unknown rungs', async () => {
  const fetchFn = (async () =>
    jsonResponse({
      asset: PLAYBACK_PLAN_BODY.asset,
      probe: null,
      probe_unavailable_reason: 'ffprobe no disponible',
      rungs: [
        { via: 'serve', available: true, recommended: true },
        { via: 'hls', available: true, recommended: false }
      ],
      active_streams: { piped: 0, transcodes: 0 }
    })) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  const plan = await client.getPlaybackPlan('asset-1');
  assert.equal(plan.probe, null);
  assert.equal(plan.probeUnavailableReason, 'ffprobe no disponible');
  // Un peldaño que esta versión no conoce («hls») no entra en la escalera.
  assert.deepEqual(
    plan.rungs.map((rung) => rung.via),
    ['serve']
  );
});

test('backend playback: createPlaybackTicket POSTs the rung and resolves the stream URL against the base', async () => {
  let url: string | undefined;
  let method: string | undefined;
  let body: unknown;
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    url = String(input);
    method = init?.method;
    body = JSON.parse(String(init?.body));
    return jsonResponse({
      url: '/api/v1/media/asset-1/stream?via=remux&ticket=abc.def',
      expires_at: '2026-12-31T10:35:00+00:00'
    });
  }) as typeof fetch;

  const client = createBackendClient('http://192.168.1.50:8000', fetchFn, 'ca_dev_tv');
  const ticket = await client.createPlaybackTicket('asset-1', 'remux');
  assert.equal(url, 'http://192.168.1.50:8000/api/v1/media/asset-1/ticket');
  assert.equal(method, 'POST');
  assert.deepEqual(body, { via: 'remux' });
  // El backend devuelve una ruta del origen: el cliente la resuelve
  // contra la base del enlace para dársela tal cual al <video>.
  assert.equal(ticket.url, 'http://192.168.1.50:8000/api/v1/media/asset-1/stream?via=remux&ticket=abc.def');
  assert.equal(ticket.expiresAt, '2026-12-31T10:35:00+00:00');
});

test('backend playback: reportMediaProgress sends position and duration as QUERY params (the real contract)', async () => {
  let url: string | undefined;
  let method: string | undefined;
  let body: unknown;
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    url = String(input);
    method = init?.method;
    body = init?.body;
    return jsonResponse({ media_id: 'asset-1', last_position: 42.5, duration: 120, is_watched: false });
  }) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  await client.reportMediaProgress('asset-1', 42.5, 120);
  assert.equal(method, 'POST');
  // El endpoint de FastAPI declara position/duration como escalares:
  // los lee de la query, no de un cuerpo JSON. Un cuerpo sería un 422.
  assert.equal(url, 'http://127.0.0.1:8000/api/v1/media/asset-1/progress?position=42.5&duration=120');
  assert.equal(body, undefined);
});

function planWith(piped: number, transcodes: number): BackendPlaybackPlan {
  return {
    asset: {
      id: 'asset-1',
      resourceId: 'course-1',
      lessonId: null,
      mediaType: 'video',
      fileName: 'a.mp4',
      fileSize: 1,
      mimeType: 'video/mp4'
    },
    probe: null,
    probeUnavailableReason: null,
    rungs: [
      { via: 'serve', available: true, recommended: true },
      { via: 'remux', available: true, recommended: false },
      { via: 'transcode', available: true, recommended: false }
    ],
    activeStreams: { piped, transcodes }
  };
}

test('backend playback: the busy mirror follows the host caps (serve never busy, pipes share 2, transcode has 1)', () => {
  assert.equal(playbackRungBusy(planWith(2, 1), 'serve'), false);
  assert.equal(playbackRungBusy(planWith(0, 0), 'remux'), false);
  assert.equal(playbackRungBusy(planWith(1, 0), 'remux'), false);
  assert.equal(playbackRungBusy(planWith(2, 0), 'remux'), true);
  assert.equal(playbackRungBusy(planWith(1, 0), 'transcode'), false);
  // La transcodificación se agota por su propio hueco aunque quede tubo.
  assert.equal(playbackRungBusy(planWith(1, 1), 'transcode'), true);
  assert.equal(playbackRungBusy(planWith(2, 0), 'transcode'), true);
});

test('backend playback: the ladder climbs to the next AVAILABLE rung and stops at the top', () => {
  const plan = planWith(0, 0);
  assert.equal(recommendedPlaybackRung(plan)?.via, 'serve');
  assert.equal(nextPlaybackRung(plan, 'serve')?.via, 'remux');
  assert.equal(nextPlaybackRung(plan, 'remux')?.via, 'transcode');
  assert.equal(nextPlaybackRung(plan, 'transcode'), null);

  const noRemux: BackendPlaybackPlan = {
    ...plan,
    rungs: [
      { via: 'serve', available: true, recommended: true },
      { via: 'remux', available: false, recommended: false },
      { via: 'transcode', available: true, recommended: false }
    ]
  };
  // Subir salta el peldaño no disponible: de serve a transcode.
  assert.equal(nextPlaybackRung(noRemux, 'serve')?.via, 'transcode');

  const unmarked: BackendPlaybackPlan = {
    ...plan,
    rungs: plan.rungs.map((rung) => ({ ...rung, recommended: false }))
  };
  // Sin recomendado marcado, el primero disponible hace las veces.
  assert.equal(recommendedPlaybackRung(unmarked)?.via, 'serve');
});

test('backend playback: STREAM_BUSY classifies only as the unified 429', async () => {
  const failing = (body: unknown, status: number) => (async () => jsonResponse(body, status)) as typeof fetch;

  const busyClient = createBackendClient(
    'http://192.168.1.50:8000',
    failing({ detail: { error: { code: 'STREAM_BUSY', message: 'lleno' } } }, 429)
  );
  await assert.rejects(busyClient.createPlaybackTicket('asset-1', 'transcode'), (err: unknown) => {
    assert.ok(isBackendStreamBusy(err));
    assert.equal(isBackendDeviceRejection(err), false);
    return true;
  });

  const other429 = createBackendClient(
    'http://192.168.1.50:8000',
    failing({ detail: { error: { code: 'RATE_LIMITED', message: 'despacio' } } }, 429)
  );
  await assert.rejects(other429.createPlaybackTicket('asset-1', 'serve'), (err: unknown) => {
    assert.equal(isBackendStreamBusy(err), false);
    return true;
  });
});

test('backend playback wiring: the browse offers host playback only for video/audio with a linked backend, and no ticket URL is ever persisted', () => {
  // Las vistas (.tsx) no son importables en el runner; el pin es de
  // fuente, como los demás pines de cableado del enlace.
  const browse = readFileSync(new URL('../src/pages/DuplicateBrowse.tsx', import.meta.url), 'utf8');
  assert.ok(browse.includes('getConfiguredBackendClient()'), 'El hojeo resuelve el cliente enlazado por defecto');
  assert.ok(browse.includes('<HostPlayback'), 'El hojeo monta la acción de emisión en el activo desplegado');
  assert.ok(
    browse.includes("asset.mediaType === 'video' || asset.mediaType === 'audio'"),
    'La acción solo se ofrece en activos de vídeo/audio'
  );
  assert.ok(
    browse.includes('playbackClient !== null'),
    'Sin enlace no hay acción: la nota de emisión queda como estaba'
  );

  const playback = readFileSync(new URL('../src/pages/HostPlayback.tsx', import.meta.url), 'utf8');
  assert.ok(playback.includes('client.getPlaybackPlan(asset.id)'), 'La acción pide el plan al anfitrión');
  assert.ok(playback.includes('client.createPlaybackTicket(asset.id, via)'), 'Reproducir acuña el vale del peldaño');
  assert.ok(
    playback.includes('client.reportMediaProgress('),
    'El progreso se reporta al endpoint existente, a mejor esfuerzo'
  );
  // El vale caduca en minutos y vive solo en el estado del reproductor:
  // ninguna escritura a un almacén puede aparecer en esta superficie.
  assert.equal(playback.includes('localStorage'), false, 'La URL con vale no se persiste (localStorage)');
  assert.equal(playback.includes('sessionStorage'), false, 'La URL con vale no se persiste (sessionStorage)');
  assert.equal(playback.includes('duplicateStore'), false, 'La URL con vale no entra en el almacén de la copia');
});

test('backend inbox: uploadToInbox sends ONLY the files (the backend picks the folder from the credential)', async () => {
  let url: string | undefined;
  let method: string | undefined;
  let form: FormData | undefined;
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    url = String(input);
    method = init?.method;
    form = init?.body as FormData;
    return jsonResponse({ device: 'ipad-de-clara', landed: ['tema.mp4', 'tema (2).mp4'] }, 201);
  }) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn, 'ca_dev_x');
  const result = await client.uploadToInbox([
    new File(['a'], 'tema.mp4', { type: 'video/mp4' }),
    new File(['b'], 'tema.mp4', { type: 'video/mp4' })
  ]);
  assert.equal(url, 'http://127.0.0.1:8000/api/v1/library/inbox');
  assert.equal(method, 'POST');
  // Ni dispositivo ni carpeta viajan en el form: la carpeta de la
  // bandeja la decide el backend desde el token (V6a).
  assert.deepEqual([...form!.keys()], ['files', 'files']);
  assert.equal(result.device, 'ipad-de-clara');
  assert.deepEqual(result.landed, ['tema.mp4', 'tema (2).mp4']);
});

test('backend inbox: listInbox parses the pending items (device, file, size, uploaded_at)', async () => {
  const fetchFn = (async () =>
    jsonResponse([
      { device: 'ipad-de-clara', file: 'tema.mp4', size: 1048576, uploaded_at: '2026-12-31T09:12:00+00:00' },
      { device: 'anfitrion', file: 'apuntes.pdf', size: 2048, uploaded_at: '2026-12-31T09:15:00+00:00' }
    ])) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  const items = await client.listInbox();
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], {
    device: 'ipad-de-clara',
    file: 'tema.mp4',
    size: 1048576,
    uploadedAt: '2026-12-31T09:12:00+00:00'
  });
  assert.equal(items[1].device, 'anfitrion');
});

test('backend inbox: the review list from the LAN classifies as management local-only (403 of V6a)', async () => {
  const fetchFn = (async () =>
    jsonResponse(
      { detail: { error: { code: 'DEVICE_MANAGEMENT_LOCAL_ONLY', message: 'solo el anfitrión' } } },
      403
    )) as typeof fetch;

  const client = createBackendClient('http://192.168.1.50:8000', fetchFn, 'ca_dev_x');
  await assert.rejects(client.listInbox(), (err: unknown) => isBackendDeviceManagementLocalOnly(err));
});

test('backend inbox: acceptInboxItem POSTs device/file/folder and parses the pass summary', async () => {
  let url: string | undefined;
  let body: unknown;
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    url = String(input);
    body = JSON.parse(String(init?.body));
    return jsonResponse({
      device: 'ipad-de-clara',
      file: 'tema.mp4',
      folder: 'Curso de piano',
      landed_as: 'tema.mp4',
      scan: { discovered: 3, created: 1, updated: 0, already_known: 2, errors: [], warnings: [] },
      scan_error: null
    });
  }) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  const result = await client.acceptInboxItem('ipad-de-clara', 'tema.mp4', 'Curso de piano');
  assert.equal(url, 'http://127.0.0.1:8000/api/v1/library/inbox/accept');
  assert.deepEqual(body, { device: 'ipad-de-clara', file: 'tema.mp4', folder: 'Curso de piano' });
  assert.equal(result.landedAs, 'tema.mp4');
  assert.equal(result.scan?.created, 1);
  assert.equal(result.scan?.alreadyKnown, 2);
  assert.equal(result.scanError, null);
});

test('backend inbox: discardInboxItem DELETEs the encoded device/file path', async () => {
  let url: string | undefined;
  let method: string | undefined;
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    url = String(input);
    method = init?.method;
    return jsonResponse({ device: 'ipad de clara', file: 'mi tema.mp4', discarded: true });
  }) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn);
  await client.discardInboxItem('ipad de clara', 'mi tema.mp4');
  assert.equal(url, 'http://127.0.0.1:8000/api/v1/library/inbox/ipad%20de%20clara/mi%20tema.mp4');
  assert.equal(method, 'DELETE');
});

test('backend sync: syncWrites posts the queue in order and parses one verdict per write', async () => {
  let url: string | undefined;
  let body: { writes: Record<string, unknown>[] } | undefined;
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    url = String(input);
    body = JSON.parse(String(init?.body)) as { writes: Record<string, unknown>[] };
    return jsonResponse({
      results: [
        { media_asset_id: 'asset-1', kind: 'progress', device_name: null, verdict: 'applied' },
        { media_asset_id: 'asset-2', kind: 'progress', device_name: null, verdict: 'superseded' },
        { media_asset_id: 'asset-3', kind: 'progress', device_name: null, verdict: 'unknown_asset' }
      ]
    });
  }) as typeof fetch;

  const client = createBackendClient('http://127.0.0.1:8000', fetchFn, 'ca_dev_x');
  const verdicts = await client.syncWrites([
    {
      kind: 'progress',
      mediaAssetId: 'asset-1',
      position: 42,
      duration: 120,
      updatedAt: '2026-12-31T09:00:00.000Z',
      deviceName: null
    },
    {
      kind: 'progress',
      mediaAssetId: 'asset-2',
      position: 10,
      duration: 90,
      updatedAt: '2026-12-31T09:01:00.000Z',
      deviceName: null
    },
    {
      kind: 'progress',
      mediaAssetId: 'asset-3',
      position: 5,
      duration: 60,
      updatedAt: '2026-12-31T09:02:00.000Z',
      deviceName: null
    }
  ]);
  assert.equal(url, 'http://127.0.0.1:8000/api/v1/sync/writes');
  assert.deepEqual(
    body!.writes.map((write) => write.media_asset_id),
    ['asset-1', 'asset-2', 'asset-3']
  );
  assert.equal(body!.writes[0].updated_at, '2026-12-31T09:00:00.000Z');
  assert.equal(body!.writes[0].device_name, null);
  assert.deepEqual(
    verdicts.map((verdict) => verdict.verdict),
    ['applied', 'superseded', 'unknown_asset']
  );
  assert.equal(verdicts[0].mediaAssetId, 'asset-1');
});

test('backend inbox wiring: the import view mounts the inbox section only while linked, and playback progress falls into the write queue', () => {
  const view = readFileSync(new URL('../src/pages/LibraryImport.tsx', import.meta.url), 'utf8');
  assert.ok(view.includes('<InboxSection client={client}'), 'La bandeja vive en la sección de importación enlazada');
  const inbox = readFileSync(new URL('../src/pages/InboxSection.tsx', import.meta.url), 'utf8');
  assert.ok(inbox.includes('client.uploadToInbox('), 'Enviar sube a la bandeja con el token de este dispositivo');
  assert.ok(inbox.includes('client.listInbox()'), 'Revisar lista lo pendiente');
  assert.ok(inbox.includes('client.acceptInboxItem('), 'Aceptar mueve y cataloga');
  assert.ok(inbox.includes('client.discardInboxItem('), 'Descartar borra solo la copia');
  assert.ok(inbox.includes('isBackendDeviceManagementLocalOnly'), 'El 403 de gestión se nombra, sin controles');

  const playback = readFileSync(new URL('../src/pages/HostPlayback.tsx', import.meta.url), 'utf8');
  assert.ok(playback.includes('enqueueProgressWrite('), 'La marca que no llega entra en la cola de escrituras (V6b)');
  assert.ok(playback.includes('flushWriteQueue('), 'Tras cada reproducción se intenta el vaciado');

  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.ok(app.includes('flushConfiguredWriteQueue()'), 'Al abrir la app con enlace se intenta el vaciado');

  const section = readFileSync(new URL('../src/components/settings/BackendSection.tsx', import.meta.url), 'utf8');
  assert.ok(section.includes('flushWriteQueue(client)'), 'Al volver el sondeo a conectado se vacía la cola');
});

test('backend inbox wiring: a device rejection is NOT queued as a transient failure', () => {
  // El rechazo de dispositivo (401 DEVICE_TOKEN_INVALID/REVOKED) no
  // es un fallo transitorio: encolar la marca solo la haría esperar
  // vaciados que seguirán fallando hasta re-autorizar, y ese estado
  // ya tiene su superficie nombrada desde V3b (crítica fresca de
  // V6b, LOW-1). El resto de fallos del POST directo sí encola.
  const playback = readFileSync(new URL('../src/pages/HostPlayback.tsx', import.meta.url), 'utf8');
  assert.ok(
    playback.includes('if (isBackendDeviceRejection(err)) return;'),
    'El catch del reporte de progreso descarta el rechazo de dispositivo antes de encolar'
  );
});
