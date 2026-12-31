import {
  getConfiguredBackendClient,
  type BackendClient,
  type BackendProgressWrite,
  type BackendWriteVerdict
} from './backend.ts';

// La cola de escrituras (V6b, decisión 5 de la visión): las marcas
// personales que este dispositivo genera contra el catálogo del
// anfitrión (hoy solo el progreso de reproducción, V5b) ya no se
// descartan cuando el anfitrión no responde: esperan aquí, en una
// cola persistente local, y se fusionan en el anfitrión por la
// puerta de V6a (`POST /api/v1/sync/writes`) cuando el enlace
// vuelve. La fusión es del anfitrión (gana la marca más reciente
// por activo); la cola solo guarda, compacta y entrega en orden.
//
// Las SUBIDAS de ficheros no pasan por esta cola: son kilos, no
// gramos, y la pieza las deja en reintento manual (§V6b.1).

/** El tope declarado de la cola: al llenarse se descarta la
 * escritura más vieja y el descarte se cuenta (`dropped`), para que
 * la vista lo diga en vez de perder marcas en silencio. */
export const WRITE_QUEUE_MAX = 200;

/** El registro guardado: las escrituras en orden FIFO y cuántas se
 * han descartado por el tope desde que la cola existe. */
export interface WriteQueueRecord {
  writes: BackendProgressWrite[];
  dropped: number;
}

const EMPTY_RECORD: WriteQueueRecord = { writes: [], dropped: 0 };

/** La costura del guardado, inyectable en tests y stories — la
 * misma forma que el almacén de la copia ligera. */
export interface WriteQueueStore {
  readonly persistent: boolean;
  load(): Promise<WriteQueueRecord>;
  save(record: WriteQueueRecord): Promise<void>;
}

// ---------------------------------------------------------------------------
// Almacén: IndexedDB propia, con la memoria como repliegue declarado.
// ---------------------------------------------------------------------------

const WRITE_QUEUE_IDB_NAME = 'CrossedArts_WriteQueue';
const WRITE_QUEUE_IDB_VERSION = 1;
const WRITE_QUEUE_IDB_STORE = 'queue';
const WRITE_QUEUE_RECORD_KEY = 'pending';

function hasIndexedDB(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openWriteQueueIDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(WRITE_QUEUE_IDB_NAME, WRITE_QUEUE_IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(WRITE_QUEUE_IDB_STORE)) {
        db.createObjectStore(WRITE_QUEUE_IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withWriteQueueStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<T>
): Promise<T> {
  const db = await openWriteQueueIDB();
  try {
    const tx = db.transaction(WRITE_QUEUE_IDB_STORE, mode);
    const result = await run(tx.objectStore(WRITE_QUEUE_IDB_STORE));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    return result;
  } finally {
    db.close();
  }
}

/** Una escritura guardada que ya no tiene la forma esperada (una
 * versión futura escribiendo en la misma base) no entra en la cola:
 * se descarta al leer, nunca se envía a ciegas. */
function asQueuedWrite(raw: unknown): BackendProgressWrite | null {
  if (raw === null || typeof raw !== 'object') return null;
  const body = raw as Record<string, unknown>;
  if (body.kind !== 'progress') return null;
  if (typeof body.mediaAssetId !== 'string' || !body.mediaAssetId) return null;
  if (typeof body.position !== 'number' || !Number.isFinite(body.position)) return null;
  if (typeof body.duration !== 'number' || !Number.isFinite(body.duration)) return null;
  if (typeof body.updatedAt !== 'string' || !body.updatedAt) return null;
  return {
    kind: 'progress',
    mediaAssetId: body.mediaAssetId,
    position: body.position,
    duration: body.duration,
    updatedAt: body.updatedAt,
    deviceName: typeof body.deviceName === 'string' ? body.deviceName : null
  };
}

function parseRecord(raw: unknown): WriteQueueRecord {
  if (raw === null || typeof raw !== 'object') return { ...EMPTY_RECORD };
  const body = raw as Record<string, unknown>;
  const writes = Array.isArray(body.writes)
    ? body.writes.map(asQueuedWrite).filter((write): write is BackendProgressWrite => write !== null)
    : [];
  const dropped = typeof body.dropped === 'number' && Number.isFinite(body.dropped) ? body.dropped : 0;
  return { writes, dropped };
}

class DefaultWriteQueueStore implements WriteQueueStore {
  private memory: WriteQueueRecord = { ...EMPTY_RECORD };

  get persistent(): boolean {
    return hasIndexedDB();
  }

  async load(): Promise<WriteQueueRecord> {
    if (!hasIndexedDB()) return this.memory;
    try {
      const record = await withWriteQueueStore('readonly', (store) =>
        idbRequest(store.get(WRITE_QUEUE_RECORD_KEY) as IDBRequest<unknown>)
      );
      return record !== undefined ? parseRecord(record) : this.memory;
    } catch {
      // IndexedDB presente pero fallando (modo privado, cuota): la
      // memoria de la sesión sigue siendo la verdad local.
      return this.memory;
    }
  }

  async save(record: WriteQueueRecord): Promise<void> {
    this.memory = record;
    if (!hasIndexedDB()) return;
    await withWriteQueueStore('readwrite', async (store) => {
      await idbRequest(store.put(record, WRITE_QUEUE_RECORD_KEY));
    });
  }
}

export const writeQueueStore: WriteQueueStore = new DefaultWriteQueueStore();

/** Un almacén en memoria, para tests y stories: `persistent` se
 * declara, no se finge. */
export function createMemoryWriteQueueStore(
  initial: WriteQueueRecord = { writes: [], dropped: 0 },
  persistent = false
): WriteQueueStore {
  let memory: WriteQueueRecord = { writes: [...initial.writes], dropped: initial.dropped };
  return {
    persistent,
    load: () => Promise.resolve({ writes: [...memory.writes], dropped: memory.dropped }),
    save: (record) => {
      memory = { writes: [...record.writes], dropped: record.dropped };
      return Promise.resolve();
    }
  };
}

// ---------------------------------------------------------------------------
// Serialización de las mutaciones. TODAS las operaciones que leen y
// reescriben el registro (encolar, vaciar) pasan por una cadena de
// promesas a nivel de módulo: los disparadores son independientes
// (la apertura de la app, el sondeo que vuelve a «conectado», el
// montaje de la sección, el cierre del reproductor) y sin esta
// guarda dos de ellos podían cargar el mismo registro a la vez —
// dos vaciados solapados POSTeaban las mismas escrituras dos veces,
// y un encolado que aterrizaba entre la carga y el guardado de un
// vaciado quedaba sobrescrito por el resto calculado desde la carga
// vieja: la marca recién encolada se perdía justo en el escenario de
// anfitrión intermitente para el que la cola existe (crítica fresca
// de V6b, MEDIUM-1). Con la cadena, un segundo vaciado espera a que
// el primero guarde, recarga al entrar y ve la cola tal como quedó.
// ---------------------------------------------------------------------------

let mutationChain: Promise<unknown> = Promise.resolve();

function serializeMutation<T>(mutation: () => Promise<T>): Promise<T> {
  const run = mutationChain.then(mutation, mutation);
  // La cadena en sí nunca queda rechazada: el fallo de una mutación
  // lo recibe su llamador por `run`, no los que esperan detrás.
  mutationChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

// ---------------------------------------------------------------------------
// La cola: encolar (con compactación) y vaciar (con veredictos).
// ---------------------------------------------------------------------------

export interface WriteQueueStatus {
  pending: number;
  dropped: number;
  persistent: boolean;
}

export async function loadWriteQueueStatus(store: WriteQueueStore = writeQueueStore): Promise<WriteQueueStatus> {
  const record = await store.load();
  return { pending: record.writes.length, dropped: record.dropped, persistent: store.persistent };
}

/** Encola una marca de progreso. Compactación: una escritura nueva
 * de un activo sustituye a la que ya esperaba del mismo activo (la
 * fusión quedaría con la más reciente de todos modos; compactar
 * ahorra el viaje y mantiene la cola corta). Al pasar el tope se
 * descarta la más vieja y el descarte se cuenta. */
export function enqueueProgressWrite(store: WriteQueueStore, write: BackendProgressWrite): Promise<WriteQueueStatus> {
  return serializeMutation(async () => {
    const record = await store.load();
    const writes = record.writes.filter((queued) => queued.mediaAssetId !== write.mediaAssetId);
    writes.push(write);
    let dropped = record.dropped;
    while (writes.length > WRITE_QUEUE_MAX) {
      writes.shift();
      dropped += 1;
    }
    await store.save({ writes, dropped });
    return { pending: writes.length, dropped, persistent: store.persistent };
  });
}

/** El resumen de un vaciado que SÍ llegó al anfitrión: cuántas se
 * enviaron y qué dijo la fusión de cada clase. Las escrituras con
 * veredicto salen de la cola en los cuatro casos (unknown_asset se
 * cuenta, no se reintenta para siempre). */
export interface WriteFlushResult {
  sent: number;
  applied: number;
  superseded: number;
  unknownAsset: number;
  rejected: number;
  remaining: number;
  at: number;
}

let lastFlush: WriteFlushResult | null = null;

/** El último vaciado con éxito de la sesión (la vista lo lee al
 * montar; los vaciados de otras superficies lo actualizan). */
export function lastWriteFlush(): WriteFlushResult | null {
  return lastFlush;
}

/** Vacía la cola en orden contra el anfitrión. Si el POST falla
 * (red, rechazo), la cola queda INTACTA y el fallo se propaga:
 * vaciar es reintentable, nunca una pérdida. Con la cola vacía no
 * se llama al anfitrión y el resultado es todo ceros. */
export function flushWriteQueue(
  client: BackendClient,
  store: WriteQueueStore = writeQueueStore
): Promise<WriteFlushResult> {
  return serializeMutation(async () => {
    const record = await store.load();
    if (record.writes.length === 0) {
      const empty: WriteFlushResult = {
        sent: 0,
        applied: 0,
        superseded: 0,
        unknownAsset: 0,
        rejected: 0,
        remaining: 0,
        at: Date.now()
      };
      lastFlush = empty;
      return empty;
    }
    const verdicts: BackendWriteVerdict[] = await client.syncWrites(record.writes);
    // Un veredicto por escritura y en orden: salen las que tienen
    // veredicto; si el anfitrión devolviera menos (no es su contrato),
    // las restantes se quedan esperando en vez de perderse.
    const answered = Math.min(verdicts.length, record.writes.length);
    const remaining = record.writes.slice(answered);
    await store.save({ writes: remaining, dropped: record.dropped });
    const result: WriteFlushResult = {
      sent: answered,
      applied: verdicts.slice(0, answered).filter((verdict) => verdict.verdict === 'applied').length,
      superseded: verdicts.slice(0, answered).filter((verdict) => verdict.verdict === 'superseded').length,
      unknownAsset: verdicts.slice(0, answered).filter((verdict) => verdict.verdict === 'unknown_asset').length,
      rejected: verdicts.slice(0, answered).filter((verdict) => verdict.verdict === 'rejected').length,
      remaining: remaining.length,
      at: Date.now()
    };
    lastFlush = result;
    return result;
  });
}

/** El vaciado de fondo de los disparadores (abrir la app con enlace,
 * el sondeo que vuelve a «conectado», tras cada reproducción): sin
 * enlace o sin anfitrión no hace nada y devuelve null; un vaciado
 * con éxito devuelve su resumen. Nunca lanza. */
export async function flushConfiguredWriteQueue(
  store: WriteQueueStore = writeQueueStore
): Promise<WriteFlushResult | null> {
  const client = getConfiguredBackendClient();
  if (!client) return null;
  try {
    return await flushWriteQueue(client, store);
  } catch {
    return null;
  }
}
