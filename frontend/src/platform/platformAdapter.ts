
import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';
import { resolveAppLanguage } from '../i18n/resolveAppLanguage.ts';

// Contrato canónico de plataforma (decisiones: docs/tauri-hub.md §4). Ningún call site
// detecta la plataforma: pregunta al adapter (kind, supportsDirectoryPick…). Este archivo
// NO importa sqliteBridge.ts: la interfaz es la costura, el bridge un detalle tras ella.
// Sin query/execute genéricos: las DAO usan exec/run/getRowsModified/export sobre
// getDatabase(); prepare() no se usa en ningún call site. getRevision() es la revisión CAS
// persistida; getDataRevision() la local, que también avanza en escrituras fallidas o sin
// IndexedDB: son números distintos a propósito.
export type PlatformKind = 'web' | 'tauri' | 'capacitor';

export type SqlValue = string | number | Uint8Array | null;

export interface SqlResultSet {
  columns: string[];
  values: SqlValue[][];
}

export interface DatabaseHandle {
  exec(sql: string, params?: SqlValue[]): SqlResultSet[];
  run(sql: string, params?: SqlValue[]): void;
  getRowsModified(): number;
  export(): Uint8Array;
}

// Mantener en sync con DemoPresetId en db/demoPresets.ts.
export type DemoPresetId = 'full' | 'ai_data' | 'reading';

// Handle opaco: solo el adapter que lo creó puede interpretarlo. La variante path es de
// adapters nativos; web solo produce y acepta directory-handle.
export type DirectoryRef =
  | {
      readonly kind: 'directory-handle';
      readonly name: string;
      readonly handle: FileSystemDirectoryHandle;
    }
  | { readonly kind: 'path'; readonly name: string; readonly path: string };

export interface FileEntry {
  readonly name: string;
  readonly relativePath: string;
  readonly kind: 'file' | 'directory';
}

// Una URL reproducible NUNCA se persiste en SQLite, en ninguna plataforma.
export type MediaRef = { readonly lessonId: string } | { readonly path: string };

export type StorageState =
  | 'loading'
  | 'ready'
  | 'persisting'
  | 'persisted'
  | 'persistence-error'
  | 'corrupt-storage'
  | 'storage-unavailable'
  | 'stale-other-tab';

// hasUnsavedStaleEdit: edición en memoria que perdió el CAS; sigue viva hasta el reload,
// así que el usuario aún puede guardar una copia de respaldo de ella.
export interface StorageStatusReport {
  state: StorageState;
  hasIndexedDB: boolean;
  isPersistentGranted: boolean;
  lastPersistedTimestamp: number | null;
  lastError: string | null;
  approximateStorageBytes?: number;
  databaseSizeBytes: number;
  hasUnsavedStaleEdit: boolean;
}

export type StorageReport = StorageStatusReport;

// failed es un estado real y observable: la app no debe montar vistas sin base de datos.
export type InitState = 'idle' | 'initializing' | 'ready' | 'failed';

// Clases neutras de plataforma con texto controlado: openDatabase() rechaza con
// DatabaseInitializationError y la app nunca adivina la clase desde el mensaje crudo.
export type DbInitFailureCode =
  | 'wasm-unavailable'
  | 'storage-unavailable'
  | 'corrupt-storage'
  | 'schema-invalid'
  | 'stale-other-tab'
  | 'hub-pairing'
  | 'unknown';

export interface DbInitFailure {
  code: DbInitFailureCode;
  message: string;
  retryable: boolean;
  detail?: string;
}

export class DatabaseInitializationError extends Error {
  public readonly failure: DbInitFailure;
  constructor(failure: DbInitFailure) {
    super(failure.message);
    this.name = 'DatabaseInitializationError';
    this.failure = failure;
  }
}

let adapterLang: LanguageCode = resolveAppLanguage();

export function setPlatformAdapterLanguage(lang: LanguageCode): void {
  adapterLang = lang;
}

// Vive aquí, no en el bridge: todo adapter debe rechazar igual; es contrato de la
// interfaz. persistedRevision = la revisión ganadora realmente persistida.
export class StaleWriteError extends Error {
  public readonly persistedRevision: number;
  constructor(persistedRevision: number) {
    super(translateKey(adapterLang, 'db.otherTab'));
    this.name = 'StaleWriteError';
    this.persistedRevision = persistedRevision;
  }
}

export interface PlatformAdapter {
  readonly kind: PlatformKind;

  // Comparte un único init entre llamantes concurrentes. Un fallo terminal nunca es
  // silencioso: la app lee err.failure (code, message, retryable) y ofrece reintento.
  openDatabase(): Promise<void>;
  getInitState(): InitState;
  getInitFailure(): DbInitFailure | null;
  setLanguage(lang: LanguageCode): void;
  // Síncrono. Lanza si la base no está abierta o si esta pestaña va detrás de otra
  // (stale-other-tab): pasar antes por ensureInitialized()/ensureFresh().
  getDatabase(): DatabaseHandle;
  ensureInitialized(): Promise<DatabaseHandle>;
  // Recarga desde el snapshot par ANTES de la siguiente operación si otro escritor
  // persistió más nuevo. No resuelve conflictos ni sobrescribe con datos viejos.
  ensureFresh(): Promise<void>;
  // Atómico (CAS en web; COMMIT + fsync en nativo). StaleWriteError si otro escritor ganó.
  persist(): Promise<void>;
  exportDatabase(): Uint8Array;
  // Valida antes y rechaza si otro escritor va por delante; un CAS perdido deja la base
  // actual intacta.
  importDatabase(bytes: Uint8Array): Promise<void>;
  // Revisión CAS persistida (compartida). No usar para cachés derivadas: esas van con
  // getDataRevision(), que avanza en TODO intento de mutación.
  getRevision(): number;
  getDataRevision(): number;
  // Sin payload: el llamante relee vía getStorageReport()/ensureFresh().
  onExternalChange(cb: () => void): () => void;
  // El listener recibe el report actual inmediatamente; devuelve la función de baja.
  subscribeStorage(listener: (report: StorageStatusReport) => void): () => void;
  getStorageReport(): StorageStatusReport;
  getStorageEstimate(): Promise<{ usage?: number; quota?: number } | null>;
  requestPersistentStorage(): Promise<boolean>;
  // Reemplazo total: mismas reglas que importDatabase (rechazo si otro va por delante;
  // base intacta si pierde el CAS).
  resetDemo(presetId?: DemoPresetId): Promise<void>;
  loadDemoPreset(presetId?: DemoPresetId): Promise<void>;
  resetClean(): Promise<void>;
  // Borrado selectivo de la demo: elimina solo las filas registradas en
  // demo_manifest al cargar el preset (db/demoManifest.ts) y persiste. Lo que
  // el usuario creó después queda intacto.
  removeDemoData(): Promise<void>;
  // Capacidad, no detección de plataforma: ¿puede ESTE adapter reemplazar o
  // vaciar la base (presets demo, quitar demo, espacio limpio)? Un cliente hub
  // emparejado responde false y sus métodos de reemplazo RECHAZAN: la base es
  // del anfitrión y esas operaciones destructivas solo se hacen en su equipo
  // (Tauri local o web local). La UI oculta las acciones cuando es false.
  supportsDatabaseReset(): boolean;
  exportPersistedRecovery(): Promise<string | null>;
  // Acceso de recuperación: la base en memoria AUNQUE esté stale y sin lanzar. Solo para
  // el volcado de respaldo stale; nunca para leer/escribir.
  getDatabaseForRecovery(): DatabaseHandle | null;

  supportsDirectoryPick(): boolean;
  // null = el usuario canceló (nunca lanza por cancelar); lanza si la plataforma no puede elegir.
  pickDirectory(): Promise<DirectoryRef | null>;
  listDirectory(dir: DirectoryRef): Promise<FileEntry[]>;
  // Lanza un error claro si no hay directorio montado o la entrada ya no existe; nunca
  // devuelve bytes inventados.
  readFile(entry: FileEntry): Promise<Uint8Array>;
  writeFile(name: string, bytes: Uint8Array): Promise<void>;

  // Lanza un error claro si la lección no tiene archivo enlazado o la ruta sale del
  // directorio montado; nunca devuelve una URL muerta.
  mediaUrl(ref: MediaRef): Promise<string>;
  // Las URL desconocidas se ignoran: nunca revocar a ciegas una URL de otro dueño.
  revokeMediaUrl(url: string): void;
  revokeAllMediaUrls(): void;
  // Solo estado de visualización (badge de carpeta activa); nunca persistido.
  getMountedDirectoryName(): string | null;

  getHubLanUrl(): Promise<{ url: string; pairingCode: string } | null>;
}
