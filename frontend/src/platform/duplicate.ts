import { strFromU8, unzipSync } from 'fflate';
import type { BackendClient } from './backend.ts';

// La copia ligera (V4b): el catálogo del anfitrión SIN los bytes de
// media — datos, grafo, progreso, portadas y subtítulos — bajado como
// un ZIP (el paquete de V4a) y guardado en ESTE dispositivo para
// hojearlo cuando el anfitrión no está. Es una referencia de solo
// lectura: nunca se mezcla con el estado propio de la app ni se
// importa a su biblioteca (las escrituras personales encoladas son
// V6), y tocar un activo no reproduce nada: el vídeo se emite desde
// el anfitrión (V5/V7).
//
// Guardado: el paquete crudo, tal cual llegó, en una IndexedDB
// propia (`CrossedArts_Duplicate`), el mismo patrón que la caché de
// embeddings (`lib/localEmbeddings/cache.ts`): una base por
// preocupación, disponible en todas las carcasas (navegador, webview
// de Tauri/Capacitor y cliente del hub la tienen) y ajena a la base
// de datos de la app, con la que la copia no debe mezclarse. El FS
// del adaptador Tauri no sirve aquí: su `writeFile` es el diálogo de
// guardar del usuario, no un almacén silencioso de la app. Sin
// IndexedDB (tests, webviews exóticos) la copia vive en memoria y
// `persistent` lo dice: la interfaz no promete lo que no hay.

export const DUPLICATE_FORMAT = 'crossedarts-duplicate';
export const DUPLICATE_PACKAGE_VERSION = 1;

export interface DuplicateManifestCounts {
  resources: number;
  assets: number;
  concepts: number;
  connections: number;
  progress: number;
  covers: number;
  coversMissing: number;
  subtitles: number;
}

export interface DuplicateManifest {
  format: string;
  version: number;
  generatedAt: string;
  counts: DuplicateManifestCounts;
}

export interface DuplicateResource {
  id: string;
  type: string;
  title: string;
  description: string | null;
  coverPath: string | null;
  /** La entrada `covers/…` del paquete que trae ESTA portada, o null
   * cuando la referencia no produjo entrada (sin portada, remota o
   * ausente en el anfitrión: el backend lo cuenta en covers_missing). */
  coverEntry: string | null;
  category: string | null;
  status: string | null;
  sourcePath: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  /** Solo cursos. */
  difficulty: string | null;
  /** Solo libros. */
  author: string | null;
  readingPercentage: number | null;
}

export interface DuplicateModule {
  id: string;
  courseId: string;
  title: string;
  orderIndex: number;
}

export interface DuplicateLesson {
  id: string;
  moduleId: string;
  title: string;
  description: string | null;
  durationMinutes: number | null;
  isCompleted: boolean;
  lessonType: string | null;
  orderIndex: number;
}

export interface DuplicateTask {
  id: string;
  courseId: string;
  title: string;
  description: string | null;
  isCompleted: boolean;
  completedAt: string | null;
}

export interface DuplicateAsset {
  id: string;
  resourceId: string;
  lessonId: string | null;
  mediaType: string;
  filePath: string;
  fileName: string;
  fileSize: number | null;
  mimeType: string;
  createdAt: string | null;
}

/** Hay subtítulo para el activo si `subtitles` trae su id: el VTT
 * viaja en el paquete, el media nunca. */
export interface DuplicateProgress {
  mediaAssetId: string;
  lastPosition: number;
  duration: number;
  isWatched: boolean;
  updatedAt: string | null;
}

export interface DuplicateConcept {
  id: string;
  name: string;
  description: string | null;
}

export interface DuplicateConnection {
  id: string;
  sourceId: string;
  sourceType: string;
  targetId: string;
  targetType: string;
  connectionType: string;
  weight: number | null;
}

/** La copia ya abierta y parseada, lista para la vista de hojeo. */
export interface DuplicateCopy {
  manifest: DuplicateManifest;
  resources: DuplicateResource[];
  modules: DuplicateModule[];
  lessons: DuplicateLesson[];
  tasks: DuplicateTask[];
  assets: DuplicateAsset[];
  concepts: DuplicateConcept[];
  connections: DuplicateConnection[];
  progress: DuplicateProgress[];
  /** Entrada del paquete (`covers/…`) → bytes de la imagen. */
  covers: ReadonlyMap<string, Uint8Array>;
  /** Id de activo → su WebVTT. */
  subtitles: ReadonlyMap<string, string>;
  /** Tamaño del ZIP guardado, en bytes. */
  byteSize: number;
  /** Cuándo se guardó en este dispositivo (ms epoch). */
  savedAt: number;
  /** false cuando el almacén es solo memoria: la copia no sobrevive
   * a cerrar la app y la interfaz lo dice. */
  persistent: boolean;
}

/** El paquete no es una copia que esta versión sepa leer. La vista lo
 * traduce a su mensaje; `unsupportedVersion` distingue «es una copia
 * de una versión futura» (hay que actualizar la app) de «esto no es
 * una copia» (paquete corrupto o respuesta que no era un paquete). */
export class DuplicatePackageError extends Error {
  readonly unsupportedVersion: number | null;

  constructor(message: string, unsupportedVersion: number | null = null) {
    super(message);
    this.name = 'DuplicatePackageError';
    this.unsupportedVersion = unsupportedVersion;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function asCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseManifest(raw: unknown): DuplicateManifest {
  const body = asRecord(raw);
  const counts = asRecord(body.counts);
  return {
    format: asString(body.format),
    version: asCount(body.version),
    generatedAt: asString(body.generated_at),
    counts: {
      resources: asCount(counts.resources),
      assets: asCount(counts.assets),
      concepts: asCount(counts.concepts),
      connections: asCount(counts.connections),
      progress: asCount(counts.progress),
      covers: asCount(counts.covers),
      coversMissing: asCount(counts.covers_missing),
      subtitles: asCount(counts.subtitles)
    }
  };
}

function parseResource(raw: unknown): DuplicateResource {
  const body = asRecord(raw);
  return {
    id: asString(body.id),
    type: asString(body.type),
    title: asString(body.title),
    description: asNullableString(body.description),
    coverPath: asNullableString(body.cover_path),
    coverEntry: asNullableString(body.cover_entry),
    category: asNullableString(body.category),
    status: asNullableString(body.status),
    sourcePath: asNullableString(body.source_path),
    createdAt: asNullableString(body.created_at),
    updatedAt: asNullableString(body.updated_at),
    difficulty: asNullableString(body.difficulty),
    author: asNullableString(body.author),
    readingPercentage: asNullableNumber(body.reading_percentage)
  };
}

function parseModule(raw: unknown): DuplicateModule {
  const body = asRecord(raw);
  return {
    id: asString(body.id),
    courseId: asString(body.course_id),
    title: asString(body.title),
    orderIndex: asCount(body.order_index)
  };
}

function parseLesson(raw: unknown): DuplicateLesson {
  const body = asRecord(raw);
  return {
    id: asString(body.id),
    moduleId: asString(body.module_id),
    title: asString(body.title),
    description: asNullableString(body.description),
    durationMinutes: asNullableNumber(body.duration_minutes),
    isCompleted: body.is_completed === true,
    lessonType: asNullableString(body.lesson_type),
    orderIndex: asCount(body.order_index)
  };
}

function parseTask(raw: unknown): DuplicateTask {
  const body = asRecord(raw);
  return {
    id: asString(body.id),
    courseId: asString(body.course_id),
    title: asString(body.title),
    description: asNullableString(body.description),
    isCompleted: body.is_completed === true,
    completedAt: asNullableString(body.completed_at)
  };
}

function parseAsset(raw: unknown): DuplicateAsset {
  const body = asRecord(raw);
  return {
    id: asString(body.id),
    resourceId: asString(body.resource_id),
    lessonId: asNullableString(body.lesson_id),
    mediaType: asString(body.media_type),
    filePath: asString(body.file_path),
    fileName: asString(body.file_name),
    fileSize: asNullableNumber(body.file_size),
    mimeType: asString(body.mime_type),
    createdAt: asNullableString(body.created_at)
  };
}

function parseConcept(raw: unknown): DuplicateConcept {
  const body = asRecord(raw);
  return {
    id: asString(body.id),
    name: asString(body.name),
    description: asNullableString(body.description)
  };
}

function parseConnection(raw: unknown): DuplicateConnection {
  const body = asRecord(raw);
  return {
    id: asString(body.id),
    sourceId: asString(body.source_id),
    sourceType: asString(body.source_type),
    targetId: asString(body.target_id),
    targetType: asString(body.target_type),
    connectionType: asString(body.connection_type),
    weight: asNullableNumber(body.weight)
  };
}

function parseProgress(raw: unknown): DuplicateProgress {
  const body = asRecord(raw);
  return {
    mediaAssetId: asString(body.media_asset_id),
    lastPosition: asCount(body.last_position),
    duration: asCount(body.duration),
    isWatched: body.is_watched === true,
    updatedAt: asNullableString(body.updated_at)
  };
}

function parseJsonEntry(files: Record<string, Uint8Array>, name: string): unknown {
  const bytes = files[name];
  if (!bytes) {
    throw new DuplicatePackageError(`The package has no ${name} entry.`);
  }
  try {
    return JSON.parse(strFromU8(bytes));
  } catch {
    throw new DuplicatePackageError(`The package entry ${name} is not valid JSON.`);
  }
}

/** Abre el ZIP del duplicado y lo parsea entero. Lanza
 * `DuplicatePackageError` si no es un paquete, si le falta una
 * entrada o si su versión no es la que esta app sabe leer: el
 * llamador decide (y la copia anterior, si la hay, no se toca hasta
 * que ESTE parse haya pasado). */
export function parseDuplicatePackage(
  bytes: Uint8Array,
  options: { savedAt?: number; persistent?: boolean } = {}
): DuplicateCopy {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new DuplicatePackageError('The received bytes are not a ZIP package.');
  }

  const manifest = parseManifest(parseJsonEntry(files, 'manifest.json'));
  if (manifest.format !== DUPLICATE_FORMAT) {
    throw new DuplicatePackageError('The package is not a CrossedArts light duplicate.');
  }
  if (manifest.version !== DUPLICATE_PACKAGE_VERSION) {
    throw new DuplicatePackageError(
      `The duplicate package version ${manifest.version} is not readable by this app.`,
      manifest.version
    );
  }

  const catalogue = asRecord(parseJsonEntry(files, 'catalogue.json'));
  const graph = asRecord(parseJsonEntry(files, 'graph.json'));
  const progress = asArray(parseJsonEntry(files, 'progress.json'));

  const covers = new Map<string, Uint8Array>();
  const subtitles = new Map<string, string>();
  for (const [name, data] of Object.entries(files)) {
    if (name.startsWith('covers/') && data.length > 0) {
      covers.set(name, data);
    } else if (name.startsWith('subtitles/') && name.endsWith('.vtt')) {
      subtitles.set(name.slice('subtitles/'.length, -'.vtt'.length), strFromU8(data));
    }
  }

  return {
    manifest,
    resources: asArray(catalogue.resources).map(parseResource),
    modules: asArray(catalogue.modules).map(parseModule),
    lessons: asArray(catalogue.lessons).map(parseLesson),
    tasks: asArray(catalogue.tasks).map(parseTask),
    assets: asArray(catalogue.assets).map(parseAsset),
    concepts: asArray(graph.concepts).map(parseConcept),
    connections: asArray(graph.connections).map(parseConnection),
    progress: progress.map(parseProgress),
    covers,
    subtitles,
    byteSize: bytes.length,
    savedAt: options.savedAt ?? Date.now(),
    persistent: options.persistent ?? true
  };
}

// ---------------------------------------------------------------------------
// Almacén de la copia: el ZIP crudo, una sola copia por dispositivo.
// ---------------------------------------------------------------------------

export interface StoredDuplicate {
  bytes: Uint8Array;
  savedAt: number;
}

/** La costura del guardado, inyectable en tests y stories. */
export interface DuplicateStore {
  readonly persistent: boolean;
  load(): Promise<StoredDuplicate | null>;
  save(entry: StoredDuplicate): Promise<void>;
  clear(): Promise<void>;
}

const DUPLICATE_IDB_NAME = 'CrossedArts_Duplicate';
const DUPLICATE_IDB_VERSION = 1;
const DUPLICATE_IDB_STORE = 'copies';
const DUPLICATE_RECORD_KEY = 'current';

function hasIndexedDB(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDuplicateIDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DUPLICATE_IDB_NAME, DUPLICATE_IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DUPLICATE_IDB_STORE)) {
        db.createObjectStore(DUPLICATE_IDB_STORE);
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

async function withDuplicateStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T>): Promise<T> {
  const db = await openDuplicateIDB();
  try {
    const tx = db.transaction(DUPLICATE_IDB_STORE, mode);
    const result = await run(tx.objectStore(DUPLICATE_IDB_STORE));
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

/** El almacén por defecto: IndexedDB propia cuando existe (todas las
 * carcasas con webview la tienen) y memoria en su lugar. La memoria
 * es por instancia de módulo: un singleton compartido por la vista
 * de importación y la de hojeo. */
class DefaultDuplicateStore implements DuplicateStore {
  private memory: StoredDuplicate | null = null;

  get persistent(): boolean {
    return hasIndexedDB();
  }

  async load(): Promise<StoredDuplicate | null> {
    if (!hasIndexedDB()) return this.memory;
    try {
      const record = await withDuplicateStore('readonly', (store) =>
        idbRequest(store.get(DUPLICATE_RECORD_KEY) as IDBRequest<StoredDuplicate | undefined>)
      );
      return record ?? null;
    } catch {
      // IndexedDB presente pero fallando (modo privado, cuota): la
      // copia de memoria, si la hay, sigue siendo la verdad local.
      return this.memory;
    }
  }

  async save(entry: StoredDuplicate): Promise<void> {
    this.memory = entry;
    if (!hasIndexedDB()) return;
    await withDuplicateStore('readwrite', async (store) => {
      await idbRequest(store.put(entry, DUPLICATE_RECORD_KEY));
    });
  }

  async clear(): Promise<void> {
    this.memory = null;
    if (!hasIndexedDB()) return;
    await withDuplicateStore('readwrite', async (store) => {
      await idbRequest(store.delete(DUPLICATE_RECORD_KEY));
    });
  }
}

export const duplicateStore: DuplicateStore = new DefaultDuplicateStore();

/** Un almacén en memoria, para tests y stories: `persistent` se
 * declara, no se finge. */
export function createMemoryDuplicateStore(persistent = false): DuplicateStore {
  let memory: StoredDuplicate | null = null;
  return {
    persistent,
    load: () => Promise.resolve(memory),
    save: (entry) => {
      memory = entry;
      return Promise.resolve();
    },
    clear: () => {
      memory = null;
      return Promise.resolve();
    }
  };
}

/** La copia guardada, parseada; null cuando no hay ninguna. Un
 * paquete guardado que ya no parsea (no debería pasar: solo se
 * guarda lo que parseó) se devuelve como error, sin borrarlo en
 * silencio: borrar es decisión del usuario. */
export async function loadDuplicateCopy(
  store: DuplicateStore = duplicateStore
): Promise<{ copy: DuplicateCopy | null; error: DuplicatePackageError | null }> {
  const stored = await store.load();
  if (!stored) return { copy: null, error: null };
  try {
    return {
      copy: parseDuplicatePackage(stored.bytes, { savedAt: stored.savedAt, persistent: store.persistent }),
      error: null
    };
  } catch (err) {
    return {
      copy: null,
      error: err instanceof DuplicatePackageError ? err : new DuplicatePackageError('The stored copy is unreadable.')
    };
  }
}

/** Descarga la copia del anfitrión y la guarda. El orden es la
 * garantía: primero se descarga, después se PARSEA entero y solo
 * entonces se guarda — un paquete corrupto o de otra versión nunca
 * pisa la copia anterior. Los fallos del enlace llegan como
 * `BackendError` del cliente, sin envolver. */
export async function refreshDuplicateCopy(
  client: BackendClient,
  store: DuplicateStore = duplicateStore
): Promise<DuplicateCopy> {
  const bytes = await client.downloadDuplicate();
  const savedAt = Date.now();
  const copy = parseDuplicatePackage(bytes, { savedAt, persistent: store.persistent });
  await store.save({ bytes, savedAt });
  return copy;
}

export async function deleteDuplicateCopy(store: DuplicateStore = duplicateStore): Promise<void> {
  await store.clear();
}
