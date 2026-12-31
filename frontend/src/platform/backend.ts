import { defaultHubFetch } from './hubAdapter.ts';
import { normalizeHubUrl } from './hubConfig.ts';

// El backend Python del anfitrión (V2 de la visión): un plano de lote
// OPCIONAL que vigila la raíz de la biblioteca y cataloga solo. Su URL
// vive en localStorage (decisión cerrada de V2b: la caja fuerte no se
// usa para esto) y su mera presencia es el interruptor del enlace: sin
// URL guardada no se intenta ninguna llamada y la app funciona entera
// como siempre. A diferencia del hub, no hay token: el enlace es una
// herramienta del propio anfitrión (los tokens por dispositivo son V3).
export const BACKEND_URL_STORAGE_KEY = 'crossedarts-backend-url';

export type BackendScanOrigin = 'watcher' | 'manual' | 'import';

/** Resumen de una pasada tal como lo deriva la API nueva (con
 * `already_known` = discovered − created − updated ya calculado). */
export interface BackendScanSummary {
  discovered: number;
  created: number;
  updated: number;
  alreadyKnown: number;
  errors: string[];
  warnings: string[];
}

/** La última pasada dentro del status: la forma de V1 (sin
 * `already_known`, con el origen de la pasada). */
export interface BackendLastScan {
  discovered: number;
  created: number;
  updated: number;
  errors: string[];
  warnings: string[];
  origin: BackendScanOrigin | null;
}

export interface BackendLibraryStatus {
  libraryRoot: string;
  watching: boolean;
  lastScanAt: string | null;
  lastScan: BackendLastScan | null;
  lastError: string | null;
}

/** Una entrada del historial: la pasada y su resumen, o su error. El
 * origen es null cuando el backend declara uno que esta versión no
 * conoce: se presenta como desconocido, nunca disfrazado de otro. */
export interface BackendScanPass {
  scannedAt: string;
  origin: BackendScanOrigin | null;
  scan: BackendScanSummary | null;
  error: string | null;
}

export interface BackendImportResult {
  folder: string;
  landed: string[];
  scan: BackendScanSummary | null;
  scanError: string | null;
}

/** Fallo del enlace con el backend: `status` es el HTTP recibido (null
 * cuando ni siquiera hubo respuesta: red caída, backend apagado) y
 * `code` el código del estándar de error unificado del backend cuando
 * el cuerpo lo trae. Los componentes lo traducen a «no alcanzable» o
 * al mensaje del propio backend; nunca se traga en silencio. */
export class BackendError extends Error {
  readonly status: number | null;
  readonly code: string | null;

  constructor(message: string, options: { status?: number | null; code?: string | null } = {}) {
    super(message);
    this.name = 'BackendError';
    this.status = options.status ?? null;
    this.code = options.code ?? null;
  }
}

// La normalización es LA del hub (origen pelado, http/https, cualquier
// path pegado se descarta): la API del backend vive en su raíz
// (`/api/v1/...` cuelga del origen) igual que la del hub.
export function normalizeBackendUrl(input: string): string | null {
  return normalizeHubUrl(input);
}

type BackendStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): BackendStorage | null {
  return typeof localStorage !== 'undefined' ? localStorage : null;
}

/** La URL guardada, ya normalizada; un valor que ya no parsea cuenta
 * como «sin enlazar»: la app debe poder arrancar siempre sin backend. */
export function readBackendUrl(storage: BackendStorage | null = defaultStorage()): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(BACKEND_URL_STORAGE_KEY);
    return raw ? normalizeBackendUrl(raw) : null;
  } catch {
    return null;
  }
}

export function saveBackendUrl(url: string, storage: BackendStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(BACKEND_URL_STORAGE_KEY, url);
  } catch {
    // Almacenamiento no disponible: el enlace dura lo que dure la sesión.
  }
}

export function clearBackendUrl(storage: BackendStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(BACKEND_URL_STORAGE_KEY);
  } catch {
    // Sin almacenamiento no hay nada que limpiar.
  }
}

function asCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function asOrigin(value: unknown): BackendScanOrigin | null {
  return value === 'watcher' || value === 'manual' || value === 'import' ? value : null;
}

function parseSummary(raw: unknown): BackendScanSummary {
  const body = (raw ?? {}) as Record<string, unknown>;
  return {
    discovered: asCount(body.discovered),
    created: asCount(body.created),
    updated: asCount(body.updated),
    alreadyKnown: asCount(body.already_known),
    errors: asStringList(body.errors),
    warnings: asStringList(body.warnings)
  };
}

function parseStatus(raw: unknown): BackendLibraryStatus {
  const body = (raw ?? {}) as Record<string, unknown>;
  const last = (body.last_scan ?? null) as Record<string, unknown> | null;
  return {
    libraryRoot: typeof body.library_root === 'string' ? body.library_root : '',
    watching: body.watching === true,
    lastScanAt: typeof body.last_scan_at === 'string' ? body.last_scan_at : null,
    lastScan: last
      ? {
          discovered: asCount(last.discovered),
          created: asCount(last.created),
          updated: asCount(last.updated),
          errors: asStringList(last.errors),
          warnings: asStringList(last.warnings),
          origin: asOrigin(last.origin)
        }
      : null,
    lastError: typeof body.last_error === 'string' ? body.last_error : null
  };
}

function parsePass(raw: unknown): BackendScanPass {
  const body = (raw ?? {}) as Record<string, unknown>;
  return {
    scannedAt: typeof body.scanned_at === 'string' ? body.scanned_at : '',
    origin: asOrigin(body.origin),
    scan: body.scan != null ? parseSummary(body.scan) : null,
    error: typeof body.error === 'string' ? body.error : null
  };
}

function parseImportResult(raw: unknown): BackendImportResult {
  const body = (raw ?? {}) as Record<string, unknown>;
  return {
    folder: typeof body.folder === 'string' ? body.folder : '',
    landed: asStringList(body.landed),
    scan: body.scan != null ? parseSummary(body.scan) : null,
    scanError: typeof body.scan_error === 'string' ? body.scan_error : null
  };
}

/** Extrae el mensaje del estándar de error unificado
 * (`{detail: {error: {code, message}}}`); cualquier otra forma
 * (validación de FastAPI, HTML de un proxy) cae a un genérico con el
 * HTTP, nunca a un cuerpo crudo presentado como mensaje. */
async function readError(res: Response): Promise<BackendError> {
  let code: string | null = null;
  let message: string | null = null;
  try {
    const body = (await res.json()) as {
      detail?: { error?: { code?: unknown; message?: unknown } };
    };
    const error = body?.detail?.error;
    if (error && typeof error.message === 'string') {
      message = error.message;
      code = typeof error.code === 'string' ? error.code : null;
    }
  } catch {
    // Cuerpo no JSON: se queda el genérico.
  }
  return new BackendError(message ?? `Backend request failed (HTTP ${res.status}).`, {
    status: res.status,
    code
  });
}

export interface BackendClient {
  readonly baseUrl: string;
  getStatus(): Promise<BackendLibraryStatus>;
  getScans(): Promise<BackendScanPass[]>;
  scanNow(): Promise<BackendScanSummary>;
  importFiles(files: readonly File[], folder: string): Promise<BackendImportResult>;
}

/** Cliente tipado de la superficie `/api/v1/library` (V1 + V2a). El
 * fetch es inyectable para tests y sigue el patrón del hub: el default
 * es el wrapper ligado a la ventana (`defaultHubFetch`), porque un
 * `fetch` nativo sin ligar lo rechazan los navegadores reales. */
export function createBackendClient(baseUrl: string, fetchFn: typeof fetch = defaultHubFetch): BackendClient {
  const request = async (path: string, init?: RequestInit): Promise<unknown> => {
    let res: Response;
    try {
      res = await fetchFn(`${baseUrl}${path}`, init);
    } catch (err) {
      throw new BackendError(err instanceof Error ? err.message : 'Network error', { status: null });
    }
    if (!res.ok) throw await readError(res);
    try {
      return await res.json();
    } catch {
      throw new BackendError('The backend answered with a body that is not JSON.', {
        status: res.status
      });
    }
  };

  return {
    baseUrl,

    async getStatus(): Promise<BackendLibraryStatus> {
      return parseStatus(await request('/api/v1/library/status'));
    },

    async getScans(): Promise<BackendScanPass[]> {
      const raw = await request('/api/v1/library/scans');
      return Array.isArray(raw) ? raw.map(parsePass) : [];
    },

    async scanNow(): Promise<BackendScanSummary> {
      return parseSummary(await request('/api/v1/library/scan', { method: 'POST' }));
    },

    async importFiles(files: readonly File[], folder: string): Promise<BackendImportResult> {
      const form = new FormData();
      form.set('folder', folder);
      for (const file of files) form.append('files', file);
      // Sin Content-Type manual: el navegador pone el boundary del multipart.
      return parseImportResult(await request('/api/v1/library/import', { method: 'POST', body: form }));
    }
  };
}

/** El cliente del enlace guardado, o null cuando no hay URL: con null
 * ninguna llamada se intenta (el backend es opcional por diseño). */
export function getConfiguredBackendClient(
  fetchFn: typeof fetch = defaultHubFetch,
  storage: BackendStorage | null = defaultStorage()
): BackendClient | null {
  const baseUrl = readBackendUrl(storage);
  return baseUrl ? createBackendClient(baseUrl, fetchFn) : null;
}
