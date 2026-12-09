/**
 * Desktop implementation of `PlatformAdapter` (Tauri v2).
 *
 * How it works, and where it deliberately departs from the shared
 * contract (`docs/tauri-hub.md` §4, point 1) — read this before
 * changing the sync strategy:
 *
 * The contract sketches the `DatabaseHandle` (`exec` / `run`, both
 * SYNCHRONOUS) backed by one `invoke` per call (`db_exec` / `db_run`).
 * That cannot work: Tauri v2 `invoke` is async-only, there is no
 * synchronous IPC from the webview, and the DAOs call `db.exec()` /
 * `db.run()` synchronously with the result used on the next line. So
 * this adapter keeps a live sql.js mirror in the webview — exactly the
 * same object the web bridge hands out, so every DAO works unchanged —
 * and synchronizes the WHOLE file with Rust at the boundaries where the
 * interface is already async:
 *
 * - `openDatabase()`: `db_init` (creates the native file, applies the
 *   schema when fresh) + `db_export` (loads the mirror).
 * - `persist()`: `db_import` with the mirror bytes (validates the
 *   header, backs the file up, replaces it atomically, bumps the
 *   persisted revision by 1). The contract's `db_export` +
 *   `db_bump_revision` pair assumes the file is already current because
 *   writes went through rusqlite; under the mirror design the file is
 *   only current after the import, so `db_import` is the persist
 *   primitive. Observable result is the same: file synced, revision +1.
 * - `importDatabase()` / `resetDemo()` / `loadDemoPreset()` /
 *   `resetClean()`: `db_import` / `db_reset`, then the mirror is
 *   reloaded from `db_export`.
 *
 * Consequences, stated plainly so the Rust side can rely on them:
 *
 * - The Rust commands `db_exec` / `db_run` exist (the hub server and
 *   diagnostics may use them) but this adapter never calls them for the
 *   handle. If a future `DatabaseHandle` ever becomes async, the
 *   per-call design can come back; until then the mirror is the design.
 * - `export()` / `exportDatabase()` are live `db.export()` calls on the
 *   mirror (synchronous, always current). There is no stale-bytes cache
 *   to serve from: the contract's export cache exists to paper over the
 *   async `db_export`, which this design never needs.
 * - `getDataRevision()` mirrors the bridge: it advances on every
 *   `persist()` attempt and on every whole-database replacement /
 *   reload, not on every raw handle write (the handle is a bare sql.js
 *   object, as on the web).
 * - No CAS multi-tab here: one desktop instance owns the file. A
 *   `persist()` never rejects with `StaleWriteError`.
 * - `ensureFresh()` is a no-op (the file is the truth) and
 *   `onExternalChange` only fires when the hub server reports a change
 *   through the `hub-database-changed` Tauri event, which reloads the
 *   mirror from `db_export`.
 *
 * Files and media resolve against the directory picked with
 * `pickDirectory()` (a native path, never a browser handle). Lesson
 * media uses the same tiered name matching as the web
 * (`localMediaService.matchFilesToLessons` rules, replicated over
 * `FileEntry` names because that matcher is typed over browser file
 * handles): exact path, exact name, normalized stem from `media_url`,
 * normalized stem from the lesson title. An ambiguous tier never
 * guesses. `asset://` URLs are not revoked: `revokeMediaUrl` only
 * forgets the URL from the issued set.
 */

import initSqlJs from 'sql.js';
import type { Database, SqlJsStatic } from 'sql.js';

import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';
import { resolveAppLanguage } from '../i18n/resolveAppLanguage.ts';
import { SCHEMA_SQL, KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL } from '../db/schema.ts';
import { getDemoPresetSql } from '../db/demoPresets.ts';
import { isValidSqliteBuffer } from '../db/sqliteBridge.ts';
import { deployedSqliteWasmFilename, resolveSqliteWasmUrl } from '../db/sqliteWasmUrl.ts';
import {
  isSupportedMedia,
  normalizeMediaStem
} from '../services/localMediaService.ts';
import {
  DatabaseInitializationError,
  setPlatformAdapterLanguage,
  type DatabaseHandle,
  type DbInitFailure,
  type DbInitFailureCode,
  type DemoPresetId,
  type DirectoryRef,
  type FileEntry,
  type InitState,
  type MediaRef,
  type PlatformAdapter,
  type StorageState,
  type StorageStatusReport
} from './platformAdapter.ts';
import {
  convertFileSrcTauri,
  invokeTauri,
  listenTauri,
  type TauriConvertFileSrcFn,
  type TauriInvokeFn,
  type TauriListenFn
} from './tauriInvoke.ts';

/** Full DDL the native file is created with (schema + dependent indexes). */
const TAURI_SCHEMA_SQL = [
  SCHEMA_SQL,
  KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL,
  'CREATE INDEX IF NOT EXISTS idx_flashcard_lesson ON flashcard(lesson_id);'
].join('\n');

/** Event the Rust hub server emits after a phone client replaces the database. */
const HUB_DATABASE_CHANGED_EVENT = 'hub-database-changed';

/** One row of the `lesson` table, as far as media matching needs it. */
interface LessonMediaRow {
  id: string;
  title: string;
  mediaUrl: string | null;
}

let adapterLang: LanguageCode = resolveAppLanguage();

function initFailureMessages(): Record<DbInitFailureCode, { message: string; retryable: boolean }> {
  const tr = (key: string): string => translateKey(adapterLang, key);
  return {
    'wasm-unavailable': { message: tr('db.wasmFail'), retryable: true },
    'storage-unavailable': { message: tr('db.storageBlocked'), retryable: true },
    'corrupt-storage': { message: tr('db.unsafeOpen'), retryable: false },
    'schema-invalid': { message: tr('db.badSchema'), retryable: false },
    'stale-other-tab': { message: tr('db.tabUpdated'), retryable: true },
    'hub-pairing': { message: tr('db.initFail'), retryable: true },
    unknown: { message: tr('db.initFail'), retryable: true }
  };
}

/** Same keyword rules as `classifyInitError` in the web bridge. */
function classifyInitError(err: unknown): DbInitFailure {
  const detail = err instanceof Error ? err.message : String(err);
  const lower = detail.toLowerCase();
  let code: DbInitFailureCode = 'unknown';
  if (lower.includes('wasm') || lower.includes('fetch') || lower.includes('network') || lower.includes('locatefile')) {
    code = 'wasm-unavailable';
  } else if (lower.includes('indexeddb') || lower.includes('idb') || lower.includes('transaction blocked')) {
    code = 'storage-unavailable';
  } else if (
    lower.includes('schema') ||
    lower.includes('no such column') ||
    lower.includes('no such table') ||
    lower.includes('syntax error') ||
    lower.includes('table ')
  ) {
    code = 'schema-invalid';
  } else if (
    lower.includes('sqlite') ||
    lower.includes('corrupt') ||
    lower.includes('malformed') ||
    lower.includes('not a database') ||
    lower.includes('integrity') ||
    lower.includes('quick_check')
  ) {
    code = 'corrupt-storage';
  }
  return { ...initFailureMessages()[code], code, detail };
}

/** Base64 encode without blowing the stack on multi-megabyte databases. */
function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Base64 decode to fresh bytes. */
function base64ToBytes(dataB64: string): Uint8Array {
  const binary = atob(dataB64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** `a/b/c.mp4` joined onto a mounted directory, never escaping it. */
function joinMountedPath(mountedPath: string, relativePath: string): string {
  const base = mountedPath.replace(/\/+$/, '');
  const rel = relativePath.replace(/^\/+/, '');
  return `${base}/${rel}`;
}

/** Rejects `..` segments (and empty paths) before any native call sees them. */
function isSafeRelativePath(relativePath: string): boolean {
  const segments = relativePath.split('/').filter((s) => s.length > 0 && s !== '.');
  return segments.length > 0 && !segments.some((s) => s === '..');
}

/** Recovery file name, e.g. `recovery-2026-12-09T20-31-00.sqlite`. */
function recoveryFileName(now: Date): string {
  return `recovery-${now.toISOString().replace(/[:.]/g, '-')}.sqlite`;
}

export interface TauriAdapterOptions {
  invoke?: TauriInvokeFn;
  convertFileSrc?: TauriConvertFileSrcFn;
  listen?: TauriListenFn;
}

export class TauriAdapter implements PlatformAdapter {
  readonly kind = 'tauri' as const;

  private readonly invokeFn: TauriInvokeFn;
  private readonly convertFileSrcFn: TauriConvertFileSrcFn;
  private readonly listenFn: TauriListenFn;

  private db: Database | null = null;
  private initPromise: Promise<void> | null = null;
  private initState: InitState = 'idle';
  private initFailure: DbInitFailure | null = null;
  private storageState: StorageState = 'loading';
  private lastError: string | null = null;
  private lastPersistedAt: number | null = null;
  private persistedRevision = 0;
  private dataRevision = 0;
  private databaseSizeBytes = 0;
  private dbPath: string | null = null;
  private mountedDirectory: { name: string; path: string } | null = null;
  private issuedMediaUrls = new Set<string>();
  private storageListeners = new Set<(report: StorageStatusReport) => void>();
  private externalChangeListeners = new Set<() => void>();
  private hubListenerInstalled = false;
  private hubUnlisten: (() => void) | null = null;

  constructor(options: TauriAdapterOptions = {}) {
    this.invokeFn = options.invoke ?? invokeTauri;
    this.convertFileSrcFn = options.convertFileSrc ?? convertFileSrcTauri;
    this.listenFn = options.listen ?? listenTauri;
  }

  // --- Database ---------------------------------------------------------

  public async openDatabase(): Promise<void> {
    if (this.db) return;
    if (!this.initPromise) {
      this.initPromise = this.runOpen().finally(() => {
        this.initPromise = null;
      });
    }
    return this.initPromise;
  }

  private async runOpen(): Promise<void> {
    this.initState = 'initializing';
    this.initFailure = null;
    this.setStorageState('loading');
    try {
      const SQL = await this.loadSqlJs();
      const init = await this.invokeFn('db_init', { schema_sql: TAURI_SCHEMA_SQL }) as {
        revision: number;
        size_bytes: number;
        db_path: string;
        fresh: boolean;
      };
      this.persistedRevision = init.revision;
      this.databaseSizeBytes = init.size_bytes;
      this.dbPath = init.db_path;
      const exported = await this.invokeFn('db_export') as {
        data_b64: string;
        revision: number;
        size_bytes: number;
      };
      this.persistedRevision = exported.revision;
      this.databaseSizeBytes = exported.size_bytes;
      const bytes = base64ToBytes(exported.data_b64);
      this.db = this.openMirror(SQL, bytes);
      this.initState = 'ready';
      this.setStorageState('ready');
      await this.installHubListener();
    } catch (err) {
      this.db = null;
      this.initState = 'failed';
      this.initFailure =
        err instanceof DatabaseInitializationError ? err.failure : classifyInitError(err);
      this.setStorageState(
        this.initFailure.code === 'corrupt-storage' ? 'corrupt-storage' : 'storage-unavailable',
        this.initFailure.detail || this.initFailure.message
      );
      throw err instanceof DatabaseInitializationError
        ? err
        : new DatabaseInitializationError(this.initFailure);
    }
  }

  /**
   * Opens the sql.js mirror from exported bytes. A zero-length export
   * (defensive only: `db_init` applies the schema when fresh) falls back
   * to a fresh local database built from the same DDL.
   */
  private openMirror(SQL: SqlJsStatic, bytes: Uint8Array): Database {
    if (bytes.byteLength > 0 && isValidSqliteBuffer(bytes)) {
      const mirror = new SQL.Database(bytes);
      mirror.run('PRAGMA foreign_keys = ON;');
      return mirror;
    }
    const mirror = new SQL.Database();
    mirror.run('PRAGMA foreign_keys = ON;');
    mirror.run(TAURI_SCHEMA_SQL);
    return mirror;
  }

  private async loadSqlJs(): Promise<SqlJsStatic> {
    if (typeof window === 'undefined') return initSqlJs();
    return initSqlJs({
      locateFile: (file: string) =>
        resolveSqliteWasmUrl(deployedSqliteWasmFilename(file), document.baseURI)
    });
  }

  public getInitState(): InitState {
    return this.initState;
  }

  public getInitFailure(): DbInitFailure | null {
    return this.initFailure;
  }

  public setLanguage(lang: LanguageCode): void {
    adapterLang = lang;
    setPlatformAdapterLanguage(lang);
  }

  public getDatabase(): DatabaseHandle {
    if (!this.db) {
      if (this.initState === 'failed' || this.initFailure) {
        throw new DatabaseInitializationError(
          this.initFailure || { ...initFailureMessages().unknown, code: 'unknown' }
        );
      }
      throw new DatabaseInitializationError({
        ...initFailureMessages()['storage-unavailable'],
        code: 'storage-unavailable',
        detail: translateKey(adapterLang, 'db.earlyAccess')
      });
    }
    return this.db;
  }

  public async ensureInitialized(): Promise<DatabaseHandle> {
    await this.openDatabase();
    return this.getDatabase();
  }

  public async ensureFresh(): Promise<void> {
    // No-op by design: the native file is the truth and this instance
    // owns it; hub changes arrive through the `hub-database-changed`
    // event and reload the mirror there.
  }

  public async persist(): Promise<void> {
    if (!this.db) return;
    // Every persist attempt invalidates derived caches, win or lose.
    this.dataRevision += 1;
    this.setStorageState('persisting');
    try {
      const bytes = this.db.export();
      this.db.run('PRAGMA foreign_keys = ON;');
      const result = await this.invokeFn('db_import', { data_b64: bytesToBase64(bytes) }) as {
        revision: number;
      };
      this.persistedRevision = result.revision;
      this.databaseSizeBytes = bytes.byteLength;
      this.lastPersistedAt = Date.now();
      this.setStorageState('persisted');
    } catch (err) {
      this.setStorageState(
        'persistence-error',
        err instanceof Error ? err.message : String(err)
      );
      throw err;
    }
  }

  public exportDatabase(): Uint8Array {
    const db = this.getDatabase();
    const bytes = db.export();
    this.databaseSizeBytes = bytes.byteLength;
    db.run('PRAGMA foreign_keys = ON;');
    return bytes;
  }

  public async importDatabase(bytes: Uint8Array): Promise<void> {
    if (!isValidSqliteBuffer(bytes)) {
      throw new Error(translateKey(adapterLang, 'db.badFileHeader'));
    }
    const SQL = await this.loadSqlJs();
    const candidate = new SQL.Database(bytes);
    try {
      candidate.run('PRAGMA foreign_keys = ON;');
      const integrity = candidate.exec('PRAGMA quick_check;');
      if (integrity.length && integrity[0].values.length && integrity[0].values[0][0] !== 'ok') {
        throw new Error(`Imported SQLite file failed quick_check: ${String(integrity[0].values[0][0])}`);
      }
    } catch (err) {
      try { candidate.close(); } catch { /* already closed */ }
      throw err;
    }
    const result = await this.invokeFn('db_import', { data_b64: bytesToBase64(bytes) }) as {
      revision: number;
    };
    try { this.db?.close(); } catch { /* already closed */ }
    this.db = candidate;
    this.persistedRevision = result.revision;
    this.databaseSizeBytes = bytes.byteLength;
    this.dataRevision += 1;
    this.lastPersistedAt = Date.now();
    this.setStorageState('persisted');
  }

  public getRevision(): number {
    return this.persistedRevision;
  }

  public getDataRevision(): number {
    return this.dataRevision;
  }

  public onExternalChange(cb: () => void): () => void {
    this.externalChangeListeners.add(cb);
    return () => {
      this.externalChangeListeners.delete(cb);
    };
  }

  public subscribeStorage(listener: (report: StorageStatusReport) => void): () => void {
    this.storageListeners.add(listener);
    listener(this.getStorageReport());
    return () => {
      this.storageListeners.delete(listener);
    };
  }

  public getStorageReport(): StorageStatusReport {
    return {
      state: this.storageState,
      hasIndexedDB: false,
      isPersistentGranted: true,
      lastPersistedTimestamp: this.lastPersistedAt,
      lastError: this.lastError,
      approximateStorageBytes: this.databaseSizeBytes,
      databaseSizeBytes: this.databaseSizeBytes,
      hasUnsavedStaleEdit: false
    };
  }

  public async getStorageEstimate(): Promise<{ usage?: number; quota?: number } | null> {
    return { usage: this.databaseSizeBytes, quota: undefined };
  }

  public async requestPersistentStorage(): Promise<boolean> {
    // The native file is persistent by construction.
    return true;
  }

  public async resetDemo(presetId: DemoPresetId = 'full'): Promise<void> {
    await this.resetWithSql(`${TAURI_SCHEMA_SQL}\n${getDemoPresetSql(presetId)}`);
  }

  public async loadDemoPreset(presetId: DemoPresetId = 'full'): Promise<void> {
    return this.resetDemo(presetId);
  }

  public async resetClean(): Promise<void> {
    await this.resetWithSql(TAURI_SCHEMA_SQL);
  }

  private async resetWithSql(sql: string): Promise<void> {
    const SQL = await this.loadSqlJs();
    const result = await this.invokeFn('db_reset', { sql }) as { revision: number };
    const exported = await this.invokeFn('db_export') as {
      data_b64: string;
      revision: number;
      size_bytes: number;
    };
    const bytes = base64ToBytes(exported.data_b64);
    try { this.db?.close(); } catch { /* already closed */ }
    this.db = this.openMirror(SQL, bytes);
    this.persistedRevision = result.revision;
    this.databaseSizeBytes = exported.size_bytes;
    this.dataRevision += 1;
    this.lastPersistedAt = Date.now();
    this.initState = 'ready';
    this.setStorageState('persisted');
  }

  public async exportPersistedRecovery(): Promise<string | null> {
    if (!this.db) return null;
    const bytes = this.db.export();
    this.db.run('PRAGMA foreign_keys = ON;');
    const name = recoveryFileName(new Date());
    const result = await this.invokeFn('fs_write_file', {
      name,
      data_b64: bytesToBase64(bytes)
    }) as { path: string | null };
    // A null path means the user cancelled the save dialog: silent, as on web.
    if (!result.path) return null;
    return name;
  }

  public getDatabaseForRecovery(): DatabaseHandle | null {
    return this.db;
  }

  // --- Files --------------------------------------------------------------

  public supportsDirectoryPick(): boolean {
    return true;
  }

  public async pickDirectory(): Promise<DirectoryRef | null> {
    const result = await this.invokeFn('fs_pick_directory') as {
      name: string;
      path: string;
    } | null;
    if (!result) return null;
    this.mountedDirectory = { name: result.name, path: result.path };
    return { kind: 'path', name: result.name, path: result.path };
  }

  public async listDirectory(dir: DirectoryRef): Promise<FileEntry[]> {
    if (dir.kind !== 'path') {
      throw new Error('TauriAdapter cannot list a browser directory handle: native directories are paths.');
    }
    const entries = await this.invokeFn('fs_list_directory', { path: dir.path }) as FileEntry[];
    return entries.map((entry) => ({
      name: entry.name,
      relativePath: entry.relativePath,
      kind: entry.kind
    }));
  }

  public async readFile(entry: FileEntry): Promise<Uint8Array> {
    if (!this.mountedDirectory) {
      throw new Error('No media directory is mounted: pick a directory before reading files.');
    }
    if (!isSafeRelativePath(entry.relativePath)) {
      throw new Error(`Refusing to read "${entry.relativePath}": it escapes the mounted directory.`);
    }
    const result = await this.invokeFn('fs_read_file', {
      path: joinMountedPath(this.mountedDirectory.path, entry.relativePath)
    }) as { data_b64: string };
    return base64ToBytes(result.data_b64);
  }

  public async writeFile(name: string, bytes: Uint8Array): Promise<void> {
    await this.invokeFn('fs_write_file', { name, data_b64: bytesToBase64(bytes) });
  }

  // --- Media --------------------------------------------------------------

  public async mediaUrl(ref: MediaRef): Promise<string> {
    if (!this.mountedDirectory) {
      throw new Error('No media directory is mounted: pick a directory before resolving media.');
    }
    if ('path' in ref) {
      if (!isSafeRelativePath(ref.path)) {
        throw new Error(`Refusing to resolve "${ref.path}": it escapes the mounted directory.`);
      }
      const files = await this.listMountedFiles();
      const wanted = ref.path.replace(/^\/+/, '');
      const found = files.some(
        (entry) => entry.kind === 'file' && entry.relativePath === wanted
      );
      if (!found) {
        throw new Error(`No file at "${ref.path}" inside the mounted media directory.`);
      }
      const url = this.convertFileSrcFn(joinMountedPath(this.mountedDirectory.path, wanted));
      this.issuedMediaUrls.add(url);
      return url;
    }
    const lesson = this.findLessonMedia(ref.lessonId);
    if (!lesson || !lesson.mediaUrl) {
      throw new Error(`No playable local file is linked to lesson ${ref.lessonId}.`);
    }
    const files = await this.listMountedFiles();
    const matched = matchMediaFile(files, lesson);
    if (!matched) {
      throw new Error(`No playable local file is linked to lesson ${ref.lessonId}.`);
    }
    const url = this.convertFileSrcFn(
      joinMountedPath(this.mountedDirectory.path, matched.relativePath)
    );
    this.issuedMediaUrls.add(url);
    return url;
  }

  public revokeMediaUrl(url: string): void {
    // `asset://` URLs are not revocable; forgetting the URL is the whole
    // operation. Unknown URLs are ignored, never revoked blindly.
    this.issuedMediaUrls.delete(url);
  }

  public revokeAllMediaUrls(): void {
    this.issuedMediaUrls.clear();
  }

  public getMountedDirectoryName(): string | null {
    return this.mountedDirectory ? this.mountedDirectory.name : null;
  }

  // --- Desktop hub only -----------------------------------------------------

  public async getHubLanUrl(): Promise<{ url: string; pairingCode: string } | null> {
    const info = await this.invokeFn('hub_info') as {
      url: string;
      pairing_code: string;
      port: number;
    };
    return { url: info.url, pairingCode: info.pairing_code };
  }

  // --- Internals ------------------------------------------------------------

  private setStorageState(state: StorageState, error: string | null = null): void {
    this.storageState = state;
    this.lastError = error;
    if (state === 'persisted') {
      this.lastPersistedAt = Date.now();
    }
    const report = this.getStorageReport();
    for (const listener of this.storageListeners) {
      try {
        listener(report);
      } catch (err) {
        console.error('Error in storage state listener:', err);
      }
    }
  }

  private async installHubListener(): Promise<void> {
    if (this.hubListenerInstalled) return;
    this.hubListenerInstalled = true;
    try {
      this.hubUnlisten = await this.listenFn(HUB_DATABASE_CHANGED_EVENT, () => {
        void this.reloadFromHubChange();
      });
    } catch {
      // The event channel is best-effort: without it the desktop instance
      // simply does not auto-reload after a phone write (a restart or a
      // manual reload still picks the file up).
      this.hubListenerInstalled = false;
    }
  }

  /** Reloads the mirror after the hub server replaced the native file. */
  private async reloadFromHubChange(): Promise<void> {
    if (!this.db) return;
    try {
      const SQL = await this.loadSqlJs();
      const exported = await this.invokeFn('db_export') as {
        data_b64: string;
        revision: number;
        size_bytes: number;
      };
      const bytes = base64ToBytes(exported.data_b64);
      const reloaded = this.openMirror(SQL, bytes);
      try { this.db.close(); } catch { /* already closed */ }
      this.db = reloaded;
      this.persistedRevision = exported.revision;
      this.databaseSizeBytes = exported.size_bytes;
      this.dataRevision += 1;
      this.setStorageState('ready');
      for (const cb of this.externalChangeListeners) {
        try {
          cb();
        } catch (err) {
          console.error('Error in external-change listener:', err);
        }
      }
    } catch (err) {
      console.error('Failed to reload the database after a hub change:', err);
    }
  }

  /** Media files inside the mounted directory, via one `fs_list_directory`. */
  private async listMountedFiles(): Promise<FileEntry[]> {
    if (!this.mountedDirectory) return [];
    const entries = await this.invokeFn('fs_list_directory', {
      path: this.mountedDirectory.path
    }) as FileEntry[];
    return entries.filter((entry) => entry.kind === 'file' && isSupportedMedia(entry.name));
  }

  /** The lesson's `media_url` / title, or null when the lesson is unknown. */
  private findLessonMedia(lessonId: string): LessonMediaRow | null {
    if (!this.db) return null;
    const res = this.db.exec('SELECT id, title, media_url FROM lesson WHERE id = ?', [lessonId]);
    if (!res.length || !res[0].values.length) return null;
    const row = res[0].values[0];
    return {
      id: String(row[0]),
      title: String(row[1] ?? ''),
      mediaUrl: row[2] === null ? null : String(row[2])
    };
  }
}

/**
 * Tiered lesson-to-file matching over native `FileEntry` names. Same
 * rules and tiebreaks as `matchFilesToLessons` in `localMediaService`
 * (which is typed over browser file handles): exact relative path,
 * exact file name, normalized stem from `media_url`, normalized stem
 * from the lesson title. Several candidates in the best tier mean
 * ambiguity, and ambiguity never guesses: it returns null.
 */
export function matchMediaFile(
  files: FileEntry[],
  lesson: { mediaUrl: string | null; title: string }
): FileEntry | null {
  const byRelativePath = new Map<string, FileEntry>();
  const byExactName = new Map<string, FileEntry[]>();
  const byStem = new Map<string, FileEntry[]>();
  for (const file of files) {
    byRelativePath.set(file.relativePath.toLowerCase().replace(/\\/g, '/'), file);
    const exact = file.name.toLowerCase();
    const exactList = byExactName.get(exact) ?? [];
    exactList.push(file);
    byExactName.set(exact, exactList);
    const stem = normalizeMediaStem(file.name);
    if (stem) {
      const stemList = byStem.get(stem) ?? [];
      stemList.push(file);
      byStem.set(stem, stemList);
    }
  }

  let best: FileEntry[] = [];
  if (lesson.mediaUrl) {
    const cleanUrl = lesson.mediaUrl.trim().toLowerCase().replace(/\\/g, '/');
    const filenameFromUrl = cleanUrl.split('/').pop() || cleanUrl;
    const urlStem = normalizeMediaStem(filenameFromUrl);
    if (byRelativePath.has(cleanUrl)) {
      best = [byRelativePath.get(cleanUrl)!];
    } else if (byExactName.has(filenameFromUrl)) {
      best = byExactName.get(filenameFromUrl)!;
    } else if (urlStem && byStem.has(urlStem)) {
      best = byStem.get(urlStem)!;
    }
  }
  if (best.length === 0 && lesson.title) {
    const titleStem = normalizeMediaStem(lesson.title);
    if (titleStem && titleStem.length >= 3 && byStem.has(titleStem)) {
      best = byStem.get(titleStem)!;
    }
  }
  return best.length === 1 ? best[0] : null;
}

/** The adapter the app uses on desktop. */
export const tauriAdapter = new TauriAdapter();
