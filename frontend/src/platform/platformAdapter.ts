/**
 * Canonical platform interface for CrossedArts.
 *
 * The app talks to storage, files and media through this interface only;
 * each platform provides an adapter (`WebAdapter` today, `TauriAdapter`
 * and `CapacitorAdapter` later). No call site detects the platform with
 * `if (isTauri)` or similar: it asks the adapter (`adapter.kind`,
 * `adapter.supportsDirectoryPick()`).
 *
 * This file is the canonical definition (see `docs/tauri-hub.md` §4 for
 * the decisions behind each shape). It must not import `sqliteBridge.ts`:
 * the interface is the seam, the bridge is one implementation detail
 * behind it.
 *
 * Design notes that differ from the first draft in `docs/tauri-hub.md`:
 *
 * - There is no `query(sql, params)` / `execute(sql, params)`. The DAOs
 *   use `db.exec(sql)` (rows), `db.run(sql, params)` (writes),
 *   transactions as `exec('BEGIN'/'COMMIT'/'ROLLBACK')` and
 *   `getRowsModified()`; `prepare()` is never used. So the interface
 *   exposes `getDatabase(): DatabaseHandle`, where `DatabaseHandle`
 *   mirrors exactly that subset. A `TauriAdapter` implements the same
 *   handle with one command per call; transactions stay `exec`, as today.
 * - `getRevision()` is the persisted CAS revision (cross-tab); a second
 *   `getDataRevision()` is the local revision that invalidates derived
 *   caches (corpus hashes, vector lookups). They are different numbers
 *   on purpose: the local one also advances when a write fails or when
 *   the app runs without IndexedDB.
 * - `openDatabase()` is `init()` of the bridge; `getDatabase()` requires
 *   an open database and throws, as today.
 * - `exportDatabase()` stays synchronous, mirroring `db.export()`.
 *   The `TauriAdapter` (step 2) must serve it from its local
 *   representation; if that proves unworkable it is a step-2 decision,
 *   not a reason to make the web path async.
 */

import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';
import { resolveAppLanguage } from '../i18n/resolveAppLanguage.ts';

/** Where the app is running. The UI asks the adapter, never the globals. */
export type PlatformKind = 'web' | 'tauri' | 'capacitor';

/** One cell of a result row. Matches the `sql.js` value domain. */
export type SqlValue = string | number | Uint8Array | null;

/** One result set of `exec`: column names plus rows of values. */
export interface SqlResultSet {
  columns: string[];
  values: SqlValue[][];
}

/**
 * The exact database surface the DAOs use today, nothing more:
 * `exec` for reads (and for BEGIN/COMMIT/ROLLBACK), `run` for writes,
 * `getRowsModified` after a write, `export` for a whole-database snapshot.
 * No `prepare()`: no call site uses it.
 */
export interface DatabaseHandle {
  exec(sql: string, params?: SqlValue[]): SqlResultSet[];
  run(sql: string, params?: SqlValue[]): void;
  getRowsModified(): number;
  export(): Uint8Array;
}

/** Demo seed presets. Keep in sync with `DemoPresetId` in `db/demoPresets.ts`. */
export type DemoPresetId = 'full' | 'ai_data' | 'reading';

/**
 * A directory the user picked (or mounted) for media. The handle is
 * opaque: only the adapter that created the ref may interpret it. The
 * `path` variant is for native adapters (Tauri/Capacitor); the web
 * adapter only produces and accepts the `directory-handle` variant.
 */
export type DirectoryRef =
  | {
      readonly kind: 'directory-handle';
      readonly name: string;
      readonly handle: FileSystemDirectoryHandle;
    }
  | { readonly kind: 'path'; readonly name: string; readonly path: string };

/** One entry listed inside a mounted directory. Paths are `/`-separated and relative to the directory root. */
export interface FileEntry {
  readonly name: string;
  readonly relativePath: string;
  readonly kind: 'file' | 'directory';
}

/**
 * What a playable URL points at: a lesson (resolved through the
 * lesson-to-file matching, as today) or a path inside the mounted
 * directory. A URL is never persisted to SQLite, on any platform.
 */
export type MediaRef = { readonly lessonId: string } | { readonly path: string };

/** Storage lifecycle state, as reported to the UI. */
export type StorageState =
  | 'loading'
  | 'ready'
  | 'persisting'
  | 'persisted'
  | 'persistence-error'
  | 'corrupt-storage'
  | 'storage-unavailable'
  | 'stale-other-tab';

/**
 * Snapshot of the storage state. `hasUnsavedStaleEdit` is true when an
 * in-memory edit could not be persisted because another tab won the CAS
 * write: the losing edit still lives in memory until a reload discards
 * it, so the user can still save a backup copy of it.
 */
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

/** Short alias kept for existing call sites. */
export type StorageReport = StorageStatusReport;

/**
 * Terminal SQLite-init lifecycle. `failed` is a real, observable state:
 * the app must not mount its views against a missing database.
 */
export type InitState = 'idle' | 'initializing' | 'ready' | 'failed';

/**
 * Known init-failure classes, with controlled user-facing text.
 * The classes are platform-neutral (a native adapter can report a
 * corrupt file or an unavailable store too); only the underlying cause
 * differs per platform. `openDatabase()` rejects with
 * `DatabaseInitializationError` carrying one of these, so the app never
 * has to guess from a raw message.
 */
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
  /** User-facing message. Never internal English text. */
  message: string;
  /** When true, retrying is worthwhile. Never implies data loss. */
  retryable: boolean;
  /** Technical detail for the developer console only. */
  detail?: string;
}

/**
 * Init error carrying a controlled user-facing message. Keeps child
 * views from ever showing an inner exception's raw text.
 */
export class DatabaseInitializationError extends Error {
  public readonly failure: DbInitFailure;
  constructor(failure: DbInitFailure) {
    super(failure.message);
    this.name = 'DatabaseInitializationError';
    this.failure = failure;
  }
}

/** Module-level UI language for the error below (mirrors Settings). */
let adapterLang: LanguageCode = resolveAppLanguage();

/** Keeps the adapter error message in the UI language. Called by `dbBridge.setDbLanguage`. */
export function setPlatformAdapterLanguage(lang: LanguageCode): void {
  adapterLang = lang;
}

/**
 * Stale-write error (concurrency conflict). Thrown by `persist()` and by
 * whole-database replacements (`importDatabase`, `resetDemo`,
 * `resetClean`) when the persisted revision is no longer the one this
 * tab knew. `persistedRevision` is the actually persisted (winning)
 * revision. Lives here, not in the bridge, because every adapter must
 * reject the same way: it is part of the interface contract, not a web
 * implementation detail.
 */
export class StaleWriteError extends Error {
  public readonly persistedRevision: number;
  constructor(persistedRevision: number) {
    super(translateKey(adapterLang, 'db.otherTab'));
    this.name = 'StaleWriteError';
    this.persistedRevision = persistedRevision;
  }
}

export interface PlatformAdapter {
  /** Which platform the app runs on; the UI uses it to show/hide options. */
  readonly kind: PlatformKind;

  // --- Database -------------------------------------------------------
  /**
   * Opens the database. Web: SQLite WASM + IndexedDB. Tauri: native
   * SQLite file. Capacitor: native SQLite via plugin. Shares one init
   * across concurrent callers; rejects with
   * `DatabaseInitializationError` when init fails terminally. The app
   * reads `err.failure` (code, message, retryable) to show the failure
   * and offer a retry — a failed open is never silent.
   */
  openDatabase(): Promise<void>;
  /**
   * Terminal init lifecycle (`idle` / `initializing` / `ready` /
   * `failed`). The app reads it after a rejected `openDatabase()` or
   * from a lazy view that must not render against a missing database.
   */
  getInitState(): InitState;
  /**
   * The classified init failure, or null when init did not fail. Same
   * object `openDatabase()` rejects with, for callers that observe the
   * state instead of catching the rejection.
   */
  getInitFailure(): DbInitFailure | null;
  /**
   * Sets the UI language of the adapter's error messages
   * (`StaleWriteError`, init failures). The app calls it when the
   * language changes; the adapter forwards it to its implementation.
   */
  setLanguage(lang: LanguageCode): void;
  /**
   * Synchronous access to the open database handle. Throws (as today)
   * when the database is not open yet, or when this tab is known to be
   * behind another tab (`stale-other-tab`): callers must go through
   * `ensureInitialized()` / `ensureFresh()` first, as they do today.
   */
  getDatabase(): DatabaseHandle;
  /**
   * Awaits the in-flight init when there is one, then reloads from the
   * peer snapshot when another tab is ahead. Returns the handle.
   */
  ensureInitialized(): Promise<DatabaseHandle>;
  /**
   * Reloads from the peer snapshot BEFORE the next data operation when
   * another tab persisted a newer revision. Resolves no conflicts and
   * never overwrites with old data.
   */
  ensureFresh(): Promise<void>;
  /**
   * Persists the in-memory database atomically (CAS on web; COMMIT +
   * fsync on native). Rejects with `StaleWriteError` when another tab
   * won the write meanwhile.
   */
  persist(): Promise<void>;
  /** Dumps the whole database to `.sqlite` bytes (what export uses). */
  exportDatabase(): Uint8Array;
  /**
   * Replaces the whole database from `.sqlite` bytes (what import
   * uses). Validates the file first and refuses when another tab is
   * known to be ahead; a lost CAS leaves the current database intact
   * and rejects with `StaleWriteError`.
   */
  importDatabase(bytes: Uint8Array): Promise<void>;
  /**
   * Persisted CAS revision: the shared source of truth across tabs (or
   * clients). Bumped on every successful persist.
   */
  getRevision(): number;
  /**
   * Local data revision: bumped on EVERY mutation attempt of this tab,
   * whether or not the write ultimately wins. Derived caches (corpus
   * hashes, vector lookups) key on it, never on `getRevision()`.
   */
  getDataRevision(): number;
  /**
   * Fires when an external writer is detected: another tab (or client)
   * persisted a newer revision, or the peer snapshot was reloaded.
   * The callback takes no payload: the caller re-reads through
   * `getStorageReport()` / `ensureFresh()`.
   */
  onExternalChange(cb: () => void): () => void;
  /**
   * Subscribes to storage-state reports (loading / ready / persisting /
   * stale-other-tab / errors). The listener is called immediately with
   * the current report. Returns the unsubscribe function.
   */
  subscribeStorage(listener: (report: StorageStatusReport) => void): () => void;
  /** Current storage-state report. */
  getStorageReport(): StorageStatusReport;
  /** Storage quota estimate (`navigator.storage.estimate` on web), or null when unavailable. */
  getStorageEstimate(): Promise<{ usage?: number; quota?: number } | null>;
  /** Asks the platform for persistent storage; true when granted. */
  requestPersistentStorage(): Promise<boolean>;
  /**
   * Rebuilds the database from a demo preset. A whole-database
   * replacement: refuses when another tab is ahead and rejects with
   * `StaleWriteError` on a lost CAS, leaving the current database intact.
   */
  resetDemo(presetId?: DemoPresetId): Promise<void>;
  /** Same as `resetDemo` (kept as the named entry point the app uses). */
  loadDemoPreset(presetId?: DemoPresetId): Promise<void>;
  /** Rebuilds an empty database. Same replacement rules as `resetDemo`. */
  resetClean(): Promise<void>;
  /**
   * Downloads (web) or saves (native) the persisted snapshot as a
   * recovery file. Returns the file name, or null when there is nothing
   * persisted to recover.
   */
  exportPersistedRecovery(): Promise<string | null>;
  /**
   * Narrow recovery access: the in-memory database EVEN WHEN stale,
   * without throwing. Its only consumer is the stale-backup dump: after
   * losing a CAS write, the losing tab's edit still lives here until a
   * reload discards it. Returns null when there is no database at all.
   * Never use for reads or writes: `getDatabase()` (with its staleness
   * guard) stays the only access for those.
   */
  getDatabaseForRecovery(): DatabaseHandle | null;

  // --- Files ------------------------------------------------------------
  /** Can the platform let the user pick a media directory? (Web: only Chromium.) */
  supportsDirectoryPick(): boolean;
  /**
   * Opens the platform directory picker. Returns null when the user
   * cancels (never throws for a cancel). Throws when the platform
   * cannot pick a directory at all.
   */
  pickDirectory(): Promise<DirectoryRef | null>;
  /** Lists the entries of a picked directory, recursively. */
  listDirectory(dir: DirectoryRef): Promise<FileEntry[]>;
  /**
   * Reads one listed entry as bytes, resolved inside the currently
   * mounted directory. Throws a clear error when no directory is
   * mounted or the entry is gone; never returns invented bytes.
   */
  readFile(entry: FileEntry): Promise<Uint8Array>;
  /**
   * Saves a file where the user chooses (save dialog on web, with a
   * plain download as fallback). A cancelled dialog ends silently.
   */
  writeFile(name: string, bytes: Uint8Array): Promise<void>;

  // --- Media ------------------------------------------------------------
  /**
   * Playable URL for a local file (today: temporary `blob:`; Tauri:
   * `asset://`; Capacitor: `capacitor://`). Never persisted to SQLite.
   * Throws a clear error when the lesson has no linked file or the
   * path is not inside the mounted directory; never returns a dead URL.
   */
  mediaUrl(ref: MediaRef): Promise<string>;
  /**
   * Releases a URL previously issued by `mediaUrl`. Unknown URLs (not
   * issued by this adapter) are ignored, never revoked blindly.
   */
  revokeMediaUrl(url: string): void;
  /**
   * Releases every URL this adapter issued (lesson and path URLs).
   * Used when a view that played local media exits, so no `blob:` URL
   * outlives the view that needed it.
   */
  revokeAllMediaUrls(): void;
  /**
   * Name of the currently mounted media directory, or null when no
   * folder is mounted. The UI shows it as the active-folder badge; it
   * is display state, never persisted.
   */
  getMountedDirectoryName(): string | null;

  // --- Desktop hub only ---------------------------------------------------
  /**
   * Only Tauri: LAN URL and pairing code so a phone can connect to the
   * hub. Returns null on web and Capacitor.
   */
  getHubLanUrl(): Promise<{ url: string; pairingCode: string } | null>;
}
