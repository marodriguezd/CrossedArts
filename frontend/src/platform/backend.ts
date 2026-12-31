import { defaultHubFetch } from './hubAdapter.ts';
import { normalizeHubUrl } from './hubConfig.ts';

// El backend Python del anfitrión (V2 de la visión): un plano de lote
// OPCIONAL que vigila la raíz de la biblioteca y cataloga solo. Su URL
// vive en localStorage (decisión cerrada de V2b: la caja fuerte no se
// usa para esto) y su mera presencia es el interruptor del enlace: sin
// URL guardada no se intenta ninguna llamada y la app funciona entera
// como siempre. Desde V3 el enlace puede llevar además el token de
// ESTE dispositivo (emitido en el anfitrión, con nombre y revocable):
// vive junto a la URL, en su propia clave de almacenamiento local
// (espejo de la de la URL), y viaja como Bearer cuando está guardado.
// En el propio anfitrión no
// hace falta (loopback es el anfitrión); en un dispositivo de la LAN
// es la credencial que el guard del backend exige.
export const BACKEND_URL_STORAGE_KEY = 'crossedarts-backend-url';
export const BACKEND_TOKEN_STORAGE_KEY = 'crossedarts-backend-token';
export const BACKEND_WAKE_MAC_STORAGE_KEY = 'crossedarts-backend-wake-mac';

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
  /** La MAC de Wake-on-LAN del anfitrión (V7a): el estado la publica
   * para que este dispositivo la aprenda EN VIDA y pueda despertarlo
   * el día que no responda. `null` cuando el anfitrión no pudo
   * determinar una MAC válida — nunca un valor inventado. */
  wakeMac: string | null;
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

/** La respuesta de subir a la bandeja (V6a): la carpeta que la
 * CREDENCIAL eligió (el nombre del dispositivo del token; el cliente
 * no manda dispositivo: lo decide el backend) y los nombres con los
 * que aterrizó cada fichero. La subida es un lote atómico en el
 * backend: o aterriza entero o no aterriza nada. */
export interface BackendInboxUploadResult {
  device: string;
  landed: string[];
}

/** Un fichero esperando revisión en la bandeja del anfitrión (V6a):
 * quién lo envió (la carpeta del dispositivo), su nombre, tamaño y
 * cuándo llegó. La gestión es solo-loopback: desde la LAN la lista
 * responde 403 DEVICE_MANAGEMENT_LOCAL_ONLY. */
export interface BackendInboxItem {
  device: string;
  file: string;
  size: number;
  uploadedAt: string;
}

/** El veredicto de aceptar un envío: a qué carpeta fue, con qué
 * nombre aterrizó (el reclamo nunca sobrescribe) y el resumen de la
 * pasada que lo catalogó (origen `import`), o su error. */
export interface BackendInboxAcceptResult {
  device: string;
  file: string;
  folder: string;
  landedAs: string;
  scan: BackendScanSummary | null;
  scanError: string | null;
}

/** Una escritura personal encolada en el dispositivo (V6a): hoy solo
 * existe la clase `progress`, la marca de consumo que el dispositivo
 * genera contra el catálogo del anfitrión (V5b). `updatedAt` es el
 * reloj DEL DISPOSITIVO al escribir la marca: la fusión del anfitrión
 * compara marcas, no horas de llegada. `deviceName` es informativo
 * y puede ser null: esta app no guarda en ningún ajuste el nombre
 * con el que el anfitrión conoce a este dispositivo. */
export interface BackendProgressWrite {
  kind: 'progress';
  mediaAssetId: string;
  position: number;
  duration: number;
  updatedAt: string;
  deviceName: string | null;
}

/** Los veredictos de la fusión (V6a), uno por escritura y en el
 * mismo orden: `applied` ganó, `superseded` perdió contra una marca
 * más reciente, `unknown_asset` nombra un activo que el anfitrión ya
 * no tiene y `rejected` es una clase que el anfitrión no fusiona.
 * Los cuatro son finales: la escritura sale de la cola en todos. */
export type BackendWriteVerdictKind = 'applied' | 'superseded' | 'unknown_asset' | 'rejected';

export interface BackendWriteVerdict {
  mediaAssetId: string;
  kind: string;
  deviceName: string | null;
  verdict: BackendWriteVerdictKind;
}

/** Un dispositivo con nombre tal como lo lista la gestión del
 * anfitrión (V3a): la lista NUNCA trae hash ni token. `revokedAt`
 * marca la revocación; la fila queda como histórico. */
export interface BackendDevice {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** La respuesta de emisión: la forma PLANA de V3a
 * (`{id, name, created_at, last_used_at, revoked_at, token}`), no un
 * `{device, token}` anidado. El `token` en claro aparece SOLO aquí,
 * una vez: quien lo emite lo copia en ese momento o lo pierde. */
export interface BackendDeviceCreated extends BackendDevice {
  token: string;
}

/** Un peldaño de la escalera de emisión (V5a): servir el fichero tal
 * cual, reempaquetarlo al vuelo o transcodificarlo. El orden de la
 * escalera es el de esta lista: subir un peldaño es moverse a la
 * derecha (cada peldaño cuesta más CPU del anfitrión y salva más
 * ficheros que el anterior no puede reproducir). */
export type BackendStreamVia = 'serve' | 'remux' | 'transcode';

export const BACKEND_STREAM_VIA_ORDER: readonly BackendStreamVia[] = ['serve', 'remux', 'transcode'];

/** El activo del plan de emisión: la misma forma que el `GET
 * /media/{id}` del backend (metadatos, nunca bytes). */
export interface BackendPlaybackAsset {
  id: string;
  resourceId: string;
  lessonId: string | null;
  mediaType: string;
  fileName: string;
  fileSize: number | null;
  mimeType: string;
}

/** Lo que la sonda ffprobe del anfitrión vio en el fichero; null en
 * el plan cuando la sonda no está disponible (sin ffprobe o fichero
 * ilegible) — el plan lo declara en `probeUnavailableReason`. */
export interface BackendPlaybackProbe {
  container: string | null;
  videoCodec: string | null;
  audioCodec: string | null;
  durationSeconds: number | null;
}

export interface BackendPlaybackRung {
  via: BackendStreamVia;
  available: boolean;
  recommended: boolean;
}

/** El plan de emisión de un activo (V5a): qué peldaño recomienda el
 * anfitrión para este fichero, cuáles pueden correr y cuánta
 * escalera está ya en uso. Es la decisión que la interfaz presenta
 * ANTES de reproducir. */
export interface BackendPlaybackPlan {
  asset: BackendPlaybackAsset;
  probe: BackendPlaybackProbe | null;
  probeUnavailableReason: string | null;
  rungs: BackendPlaybackRung[];
  activeStreams: { piped: number; transcodes: number };
}

/** El vale de reproducción: la URL del stream ya resuelta contra la
 * base del enlace, lista para un `<video src>`. El vale va firmado
 * dentro de la URL y caduca a los minutos: vive solo en el estado
 * del reproductor, nunca en un almacén persistente. */
export interface BackendPlaybackTicket {
  url: string;
  expiresAt: string;
}

/** Los topes de la escalera en el anfitrión (backend,
 * `services/stream_ladder.py`): los peldaños por tubo (remux y
 * transcode) comparten 2 huecos y transcodificar tiene 1 propio;
 * servir es sendfile y no consume hueco. La vista los espeja para
 * explicar la ocupación ANTES de pedir un vale; el veredicto último
 * es siempre del backend (429 STREAM_BUSY al emitir). */
export const BACKEND_MAX_PIPED_STREAMS = 2;
export const BACKEND_MAX_TRANSCODE_STREAMS = 1;

/** ¿Este peldaño ya no cabe en el anfitrión según el propio plan?
 * Servir nunca está ocupado: no consume gestor. */
export function playbackRungBusy(plan: BackendPlaybackPlan, via: BackendStreamVia): boolean {
  if (via === 'serve') return false;
  if (plan.activeStreams.piped >= BACKEND_MAX_PIPED_STREAMS) return true;
  return via === 'transcode' && plan.activeStreams.transcodes >= BACKEND_MAX_TRANSCODE_STREAMS;
}

/** El peldaño que el anfitrión recomienda; si ninguno viniera
 * marcado (un plan de un backend más nuevo), el primero disponible. */
export function recommendedPlaybackRung(plan: BackendPlaybackPlan): BackendPlaybackRung | null {
  return plan.rungs.find((rung) => rung.recommended) ?? plan.rungs.find((rung) => rung.available) ?? null;
}

/** El siguiente peldaño DISPONIBLE por encima de `via` en la
 * escalera — a donde subir cuando este no se reproduce en el
 * dispositivo — o null si no hay más a donde subir. */
export function nextPlaybackRung(plan: BackendPlaybackPlan, via: BackendStreamVia): BackendPlaybackRung | null {
  const index = BACKEND_STREAM_VIA_ORDER.indexOf(via);
  for (const candidate of BACKEND_STREAM_VIA_ORDER.slice(index + 1)) {
    const rung = plan.rungs.find((item) => item.via === candidate);
    if (rung?.available) return rung;
  }
  return null;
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
    const previous = storage.getItem(BACKEND_URL_STORAGE_KEY);
    storage.setItem(BACKEND_URL_STORAGE_KEY, url);
    // La MAC aprendida es DEL anfitrión de la URL anterior: si el
    // enlace cambia de anfitrión, lo aprendido se descarta (V7b) —
    // despertar a la máquina equivocada sería peor que no despertar
    // a ninguna. Guardar la MISMA URL (p. ej. solo cambia el token)
    // no descarta nada.
    if (previous && previous !== url) storage.removeItem(BACKEND_WAKE_MAC_STORAGE_KEY);
  } catch {
    // Almacenamiento no disponible: el enlace dura lo que dure la sesión.
  }
}

export function clearBackendUrl(storage: BackendStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(BACKEND_URL_STORAGE_KEY);
    // Sin enlace no hay anfitrión al que pertenezca la MAC aprendida.
    storage.removeItem(BACKEND_WAKE_MAC_STORAGE_KEY);
  } catch {
    // Sin almacenamiento no hay nada que limpiar.
  }
}

/** El token de este dispositivo, tal como se pegó al enlazar; vacío o
 * ausente cuenta como «sin token» (en el anfitrión no hace falta). */
export function readBackendToken(storage: BackendStorage | null = defaultStorage()): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(BACKEND_TOKEN_STORAGE_KEY);
    const trimmed = raw?.trim() ?? '';
    return trimmed ? trimmed : null;
  } catch {
    return null;
  }
}

export function saveBackendToken(token: string, storage: BackendStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(BACKEND_TOKEN_STORAGE_KEY, token.trim());
  } catch {
    // Almacenamiento no disponible: el token dura lo que dure la sesión.
  }
}

export function clearBackendToken(storage: BackendStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(BACKEND_TOKEN_STORAGE_KEY);
  } catch {
    // Sin almacenamiento no hay nada que limpiar.
  }
}

/** La MAC de Wake-on-LAN aprendida del anfitrión enlazado (V7b): la
 * escribió el cliente al verla en un estado (ver `getStatus`), y es
 * lo único que permite ofrecer el despertar el día que el anfitrión
 * no responde — dormido no puede volver a enseñarla. */
export function readBackendWakeMac(storage: BackendStorage | null = defaultStorage()): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(BACKEND_WAKE_MAC_STORAGE_KEY);
    const trimmed = raw?.trim() ?? '';
    return trimmed ? trimmed : null;
  } catch {
    return null;
  }
}

export function saveBackendWakeMac(mac: string, storage: BackendStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(BACKEND_WAKE_MAC_STORAGE_KEY, mac.trim());
  } catch {
    // Almacenamiento no disponible: la MAC dura lo que dure la sesión.
  }
}

export function clearBackendWakeMac(storage: BackendStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(BACKEND_WAKE_MAC_STORAGE_KEY);
  } catch {
    // Sin almacenamiento no hay nada que limpiar.
  }
}

/** ¿Es este fallo el guard del backend rechazando el token de ESTE
 * dispositivo (inválido o revocado, 401 unificado de V3a)? Las vistas
 * lo presentan como «el anfitrión rechaza este dispositivo», con el
 * camino a renovar el token, y no reintentan en bucle. */
export function isBackendDeviceRejection(err: unknown): err is BackendError {
  return (
    err instanceof BackendError &&
    err.status === 401 &&
    (err.code === 'DEVICE_TOKEN_INVALID' || err.code === 'DEVICE_TOKEN_REVOKED')
  );
}

/** ¿Es este fallo el «la gestión de dispositivos es solo del
 * anfitrión» (403 de V3a)? El bloque de gestión lo dice tal cual y no
 * ofrece controles que el backend va a rechazar igualmente. */
export function isBackendDeviceManagementLocalOnly(err: unknown): err is BackendError {
  return err instanceof BackendError && err.status === 403 && err.code === 'DEVICE_MANAGEMENT_LOCAL_ONLY';
}

/** ¿Es este fallo el «la escalera está llena» (429 STREAM_BUSY de
 * V5a)? Puede llegar al acuñar el vale o al abrir el stream cuando
 * el plan ya quedó viejo: la vista lo presenta como ocupación del
 * anfitrión, no como un error genérico. */
export function isBackendStreamBusy(err: unknown): err is BackendError {
  return err instanceof BackendError && err.status === 429 && err.code === 'STREAM_BUSY';
}

function asCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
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
    lastError: typeof body.last_error === 'string' ? body.last_error : null,
    wakeMac: asInstant(body.wake_mac)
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

function parseInboxUploadResult(raw: unknown): BackendInboxUploadResult {
  const body = (raw ?? {}) as Record<string, unknown>;
  return {
    device: typeof body.device === 'string' ? body.device : '',
    landed: asStringList(body.landed)
  };
}

function parseInboxItem(raw: unknown): BackendInboxItem {
  const body = (raw ?? {}) as Record<string, unknown>;
  return {
    device: typeof body.device === 'string' ? body.device : '',
    file: typeof body.file === 'string' ? body.file : '',
    size: asCount(body.size),
    uploadedAt: typeof body.uploaded_at === 'string' ? body.uploaded_at : ''
  };
}

function parseInboxAcceptResult(raw: unknown): BackendInboxAcceptResult {
  const body = (raw ?? {}) as Record<string, unknown>;
  return {
    device: typeof body.device === 'string' ? body.device : '',
    file: typeof body.file === 'string' ? body.file : '',
    folder: typeof body.folder === 'string' ? body.folder : '',
    landedAs: typeof body.landed_as === 'string' ? body.landed_as : '',
    scan: body.scan != null ? parseSummary(body.scan) : null,
    scanError: typeof body.scan_error === 'string' ? body.scan_error : null
  };
}

function asVerdictKind(value: unknown): BackendWriteVerdictKind {
  // Un veredicto que esta versión no conoce no puede ser «aplicado»:
  // cae a `rejected`, que también es final para la cola (la escritura
  // sale y se cuenta), nunca a un reintento eterno.
  return value === 'applied' || value === 'superseded' || value === 'unknown_asset' ? value : 'rejected';
}

function parseWriteVerdict(raw: unknown): BackendWriteVerdict {
  const body = (raw ?? {}) as Record<string, unknown>;
  return {
    mediaAssetId: typeof body.media_asset_id === 'string' ? body.media_asset_id : '',
    kind: typeof body.kind === 'string' ? body.kind : '',
    deviceName: asInstant(body.device_name),
    verdict: asVerdictKind(body.verdict)
  };
}

function asInstant(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function parseDevice(raw: unknown): BackendDevice {
  const body = (raw ?? {}) as Record<string, unknown>;
  return {
    id: typeof body.id === 'string' ? body.id : '',
    name: typeof body.name === 'string' ? body.name : '',
    createdAt: asInstant(body.created_at) ?? '',
    lastUsedAt: asInstant(body.last_used_at),
    revokedAt: asInstant(body.revoked_at)
  };
}

function parseDeviceCreated(raw: unknown): BackendDeviceCreated {
  const body = (raw ?? {}) as Record<string, unknown>;
  return {
    ...parseDevice(body),
    token: typeof body.token === 'string' ? body.token : ''
  };
}

function asVia(value: unknown): BackendStreamVia | null {
  return value === 'serve' || value === 'remux' || value === 'transcode' ? value : null;
}

function parsePlaybackAsset(raw: unknown): BackendPlaybackAsset {
  const body = (raw ?? {}) as Record<string, unknown>;
  return {
    id: typeof body.id === 'string' ? body.id : '',
    resourceId: typeof body.resource_id === 'string' ? body.resource_id : '',
    lessonId: asInstant(body.lesson_id),
    mediaType: typeof body.media_type === 'string' ? body.media_type : '',
    fileName: typeof body.file_name === 'string' ? body.file_name : '',
    fileSize: asNullableNumber(body.file_size),
    mimeType: typeof body.mime_type === 'string' ? body.mime_type : ''
  };
}

function parsePlaybackProbe(raw: unknown): BackendPlaybackProbe | null {
  if (raw === null || typeof raw !== 'object') return null;
  const body = raw as Record<string, unknown>;
  return {
    container: asInstant(body.container),
    videoCodec: asInstant(body.video_codec),
    audioCodec: asInstant(body.audio_codec),
    durationSeconds: asNullableNumber(body.duration_seconds)
  };
}

function parsePlaybackPlan(raw: unknown): BackendPlaybackPlan {
  const body = (raw ?? {}) as Record<string, unknown>;
  const streams = (body.active_streams ?? {}) as Record<string, unknown>;
  const rungs: BackendPlaybackRung[] = [];
  if (Array.isArray(body.rungs)) {
    for (const rawRung of body.rungs) {
      const rung = (rawRung ?? {}) as Record<string, unknown>;
      const via = asVia(rung.via);
      // Un peldaño que esta versión no conoce no se presenta: la
      // escalera de la vista es la de los tres peldaños de V5a.
      if (via) rungs.push({ via, available: rung.available === true, recommended: rung.recommended === true });
    }
  }
  return {
    asset: parsePlaybackAsset(body.asset),
    probe: parsePlaybackProbe(body.probe),
    probeUnavailableReason: asInstant(body.probe_unavailable_reason),
    rungs,
    activeStreams: { piped: asCount(streams.piped), transcodes: asCount(streams.transcodes) }
  };
}

function parsePlaybackTicket(raw: unknown, baseUrl: string): BackendPlaybackTicket {
  const body = (raw ?? {}) as Record<string, unknown>;
  const rawUrl = typeof body.url === 'string' ? body.url : '';
  // El backend devuelve la URL del stream como ruta del origen
  // (`/api/v1/media/…?via=…&ticket=…`), porque no conoce el origen
  // público por el que se le habla: se resuelve contra la base del
  // enlace para dársela tal cual al elemento de media. Una URL ya
  // absoluta (un backend futuro) se respeta.
  const url = rawUrl.startsWith('/') ? `${baseUrl}${rawUrl}` : rawUrl;
  return {
    url,
    expiresAt: typeof body.expires_at === 'string' ? body.expires_at : ''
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
  listDevices(): Promise<BackendDevice[]>;
  createDevice(name: string): Promise<BackendDeviceCreated>;
  revokeDevice(id: string): Promise<BackendDevice>;
  /** El paquete del duplicado ligero (V4a) como bytes crudos del ZIP:
   * abrirlo y guardarlo es trabajo de `platform/duplicate.ts`, no del
   * cliente. Los fallos son los del enlace (BackendError, con el 401
   * del guard clasificable por `isBackendDeviceRejection`). */
  downloadDuplicate(): Promise<Uint8Array>;
  /** El plan de emisión de un activo (V5a): peldaño recomendado,
   * peldaños disponibles y ocupación de la escalera, para presentar
   * la decisión ANTES de reproducir. */
  getPlaybackPlan(mediaId: string): Promise<BackendPlaybackPlan>;
  /** Acuña el vale de un peldaño de un activo (V5a): la URL firmada
   * que el elemento de media puede abrir sin Bearer. El vale vive
   * solo en el estado del reproductor; nunca se persiste. */
  createPlaybackTicket(mediaId: string, via: BackendStreamVia): Promise<BackendPlaybackTicket>;
  /** La marca de consumo del activo en el anfitrión (telemetría del
   * backend: NUNCA mueve el estado de aprendizaje, que es del
   * cliente). `position` y `duration` viajan como parámetros de
   * query: es el contrato real del endpoint (FastAPI los lee de la
   * query, no del cuerpo). Pensada a mejor esfuerzo: quien llama
   * descarta el fallo en silencio. */
  reportMediaProgress(mediaId: string, position: number, duration: number): Promise<void>;
  /** Sube ficheros a la bandeja del anfitrión (V6a): aterrizan en
   * `<raíz>/_bandeja/<dispositivo>/` a la espera de revisión, sin
   * catalogarse. El cliente NO manda dispositivo ni carpeta: la
   * carpeta la decide el backend desde la credencial presentada.
   * Las subidas NO se encolan: sin anfitrión, el fallo es el
   * veredicto y reintentar es manual. */
  uploadToInbox(files: readonly File[]): Promise<BackendInboxUploadResult>;
  /** Lo que espera revisión en la bandeja (V6a, gestión del
   * anfitrión): solo-loopback; desde la LAN el guard responde 403
   * DEVICE_MANAGEMENT_LOCAL_ONLY, clasificable con
   * `isBackendDeviceManagementLocalOnly`. */
  listInbox(): Promise<BackendInboxItem[]>;
  /** Acepta un envío: lo mueve a `<raíz>/<folder>/` y la pasada del
   * vigilante lo cataloga (V6a, solo-loopback). */
  acceptInboxItem(device: string, file: string, folder: string): Promise<BackendInboxAcceptResult>;
  /** Descarta un envío: borra SOLO la copia de la bandeja; el
   * fichero del dispositivo que lo envió no se toca (V6a,
   * solo-loopback). */
  discardInboxItem(device: string, file: string): Promise<void>;
  /** La puerta de fusión de las escrituras encoladas (V6a): un
   * veredicto por escritura, en el mismo orden. Es el destino de la
   * cola de `platform/writeQueue.ts` cuando el enlace vuelve. */
  syncWrites(writes: readonly BackendProgressWrite[]): Promise<BackendWriteVerdict[]>;
}

/** Cliente tipado de la superficie `/api/v1/library` (V1 + V2a) y
 * `/api/v1/devices` (V3a). El fetch es inyectable para tests y sigue
 * el patrón del hub: el default es el wrapper ligado a la ventana
 * (`defaultHubFetch`), porque un `fetch` nativo sin ligar lo
 * rechazan los navegadores reales. El `deviceToken`, cuando está,
 * viaja como Bearer en cada llamada: es la credencial de ESTE
 * dispositivo ante el guard del backend (V3). El almacenamiento,
 * también inyectable, es donde el cliente aprende la MAC de
 * Wake-on-LAN del anfitrión al sondear su estado (V7b). */
export function createBackendClient(
  baseUrl: string,
  fetchFn: typeof fetch = defaultHubFetch,
  deviceToken: string | null = null,
  storage: BackendStorage | null = defaultStorage()
): BackendClient {
  const fetchResponse = async (path: string, init?: RequestInit): Promise<Response> => {
    let res: Response;
    try {
      const headers = new Headers(init?.headers);
      if (deviceToken) headers.set('Authorization', `Bearer ${deviceToken}`);
      res = await fetchFn(`${baseUrl}${path}`, { ...init, headers });
    } catch (err) {
      throw new BackendError(err instanceof Error ? err.message : 'Network error', { status: null });
    }
    if (!res.ok) throw await readError(res);
    return res;
  };

  const request = async (path: string, init?: RequestInit): Promise<unknown> => {
    const res = await fetchResponse(path, init);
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
      const status = parseStatus(await request('/api/v1/library/status'));
      // Aprender la MAC de Wake-on-LAN de este anfitrión (V7b): se
      // guarda junto al enlace SOLO si este cliente es el del enlace
      // guardado (la MAC es de ESE anfitrión, no de cualquier
      // servidor sondeado) y solo cuando el estado trae una: un
      // `null` nunca borra la aprendida, y un sondeo fallido ni
      // siquiera llega aquí — el anfitrión dormido no puede
      // desenseñar su MAC.
      if (status.wakeMac && storage && readBackendUrl(storage) === baseUrl) {
        saveBackendWakeMac(status.wakeMac, storage);
      }
      return status;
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
    },

    async listDevices(): Promise<BackendDevice[]> {
      const raw = await request('/api/v1/devices');
      return Array.isArray(raw) ? raw.map(parseDevice) : [];
    },

    async createDevice(name: string): Promise<BackendDeviceCreated> {
      return parseDeviceCreated(
        await request('/api/v1/devices', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name })
        })
      );
    },

    async revokeDevice(id: string): Promise<BackendDevice> {
      return parseDevice(await request(`/api/v1/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }));
    },

    async downloadDuplicate(): Promise<Uint8Array> {
      const res = await fetchResponse('/api/v1/library/duplicate');
      return new Uint8Array(await res.arrayBuffer());
    },

    async getPlaybackPlan(mediaId: string): Promise<BackendPlaybackPlan> {
      return parsePlaybackPlan(await request(`/api/v1/media/${encodeURIComponent(mediaId)}/playback`));
    },

    async createPlaybackTicket(mediaId: string, via: BackendStreamVia): Promise<BackendPlaybackTicket> {
      return parsePlaybackTicket(
        await request(`/api/v1/media/${encodeURIComponent(mediaId)}/ticket`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ via })
        }),
        baseUrl
      );
    },

    async reportMediaProgress(mediaId: string, position: number, duration: number): Promise<void> {
      const query = new URLSearchParams({ position: String(position), duration: String(duration) });
      await request(`/api/v1/media/${encodeURIComponent(mediaId)}/progress?${query.toString()}`, {
        method: 'POST'
      });
    },

    async uploadToInbox(files: readonly File[]): Promise<BackendInboxUploadResult> {
      const form = new FormData();
      // Sin campo de dispositivo ni de carpeta: la carpeta de la
      // bandeja la elige el backend desde la credencial (V6a).
      for (const file of files) form.append('files', file);
      // Sin Content-Type manual: el navegador pone el boundary del multipart.
      return parseInboxUploadResult(await request('/api/v1/library/inbox', { method: 'POST', body: form }));
    },

    async listInbox(): Promise<BackendInboxItem[]> {
      const raw = await request('/api/v1/library/inbox');
      return Array.isArray(raw) ? raw.map(parseInboxItem) : [];
    },

    async acceptInboxItem(device: string, file: string, folder: string): Promise<BackendInboxAcceptResult> {
      return parseInboxAcceptResult(
        await request('/api/v1/library/inbox/accept', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ device, file, folder })
        })
      );
    },

    async discardInboxItem(device: string, file: string): Promise<void> {
      await request(`/api/v1/library/inbox/${encodeURIComponent(device)}/${encodeURIComponent(file)}`, {
        method: 'DELETE'
      });
    },

    async syncWrites(writes: readonly BackendProgressWrite[]): Promise<BackendWriteVerdict[]> {
      const raw = (await request('/api/v1/sync/writes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          writes: writes.map((write) => ({
            kind: write.kind,
            media_asset_id: write.mediaAssetId,
            position: write.position,
            duration: write.duration,
            updated_at: write.updatedAt,
            device_name: write.deviceName
          }))
        })
      })) as Record<string, unknown> | null;
      const results = raw?.results;
      return Array.isArray(results) ? results.map(parseWriteVerdict) : [];
    }
  };
}

/** El cliente del enlace guardado, o null cuando no hay URL: con null
 * ninguna llamada se intenta (el backend es opcional por diseño).
 * Lleva el token de este dispositivo guardado, si lo hay. */
export function getConfiguredBackendClient(
  fetchFn: typeof fetch = defaultHubFetch,
  storage: BackendStorage | null = defaultStorage()
): BackendClient | null {
  const baseUrl = readBackendUrl(storage);
  return baseUrl ? createBackendClient(baseUrl, fetchFn, readBackendToken(storage), storage) : null;
}
