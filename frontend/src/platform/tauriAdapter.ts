
import initSqlJs from 'sql.js';
import type { Database, SqlJsStatic } from 'sql.js';

import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';
import { resolveAppLanguage } from '../i18n/resolveAppLanguage.ts';
import { SCHEMA_SQL, KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL } from '../db/schema.ts';
import { getDemoPresetSql } from '../db/demoPresets.ts';
import { isValidSqliteBuffer } from '../db/sqliteBridge.ts';
import { deployedSqliteWasmFilename, resolveSqliteWasmUrl } from '../db/sqliteWasmUrl.ts';
import { isSupportedMedia } from '../services/localMediaService.ts';
import { matchMediaFile } from './mediaMatch.ts';

export { matchMediaFile } from './mediaMatch.ts';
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

const TAURI_SCHEMA_SQL = [
  SCHEMA_SQL,
  KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL,
  'CREATE INDEX IF NOT EXISTS idx_flashcard_lesson ON flashcard(lesson_id);'
].join('\n');

// Evento que emite el servidor hub de Rust tras reemplazar la base un cliente teléfono.
const HUB_DATABASE_CHANGED_EVENT = 'hub-database-changed';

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

// Por bloques: btoa sobre la cadena entera desbordaba la pila con bases de varios MB.
function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(dataB64: string): Uint8Array {
  const binary = atob(dataB64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function joinMountedPath(mountedPath: string, relativePath: string): string {
  const base = mountedPath.replace(/\/+$/, '');
  const rel = relativePath.replace(/^\/+/, '');
  return `${base}/${rel}`;
}

// Rechaza segmentos .. (y rutas vacías) antes de que ninguna llamada nativa los vea:
// nunca escapar del directorio montado.
function isSafeRelativePath(relativePath: string): boolean {
  const segments = relativePath.split('/').filter((s) => s.length > 0 && s !== '.');
  return segments.length > 0 && !segments.some((s) => s === '..');
}

function recoveryFileName(now: Date): string {
  return `recovery-${now.toISOString().replace(/[:.]/g, '-')}.sqlite`;
}

export interface TauriAdapterOptions {
  invoke?: TauriInvokeFn;
  convertFileSrc?: TauriConvertFileSrcFn;
  listen?: TauriListenFn;
}

// Adapter Tauri v2. Desviación deliberada del contrato (docs/tauri-hub.md §4.1): invoke es
// async-only y las DAO llaman exec/run en síncrono, así que se mantiene un espejo sql.js
// vivo en el webview (el mismo objeto que entrega el bridge web) y el archivo entero se
// sincroniza con Rust en las fronteras ya async: openDatabase = db_init + db_export;
// persist = db_import (valida cabecera, respalda, reemplaza atómico, revisión +1). Por eso
// db_exec/db_run existen en Rust pero este adapter nunca los llama para el handle, y
// export() es db.export() en vivo sobre el espejo, sin caché de bytes stale. Sin CAS
// multi-pestaña: una sola instancia posee el archivo y persist nunca da StaleWriteError.
// ensureFresh es no-op; los cambios del hub llegan por el evento hub-database-changed y
// recargan el espejo. El matching de media replica las reglas de localMediaService sobre
// nombres FileEntry (ese matcher está tipado sobre handles de navegador): ruta exacta,
// nombre exacto, stem normalizado de media_url, stem del título; un nivel ambiguo nunca
// adivina. Las URL asset:// no se revocan: revoke solo las olvida del conjunto emitido.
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

  // Un export de longitud cero (defensivo: db_init ya aplica el esquema en fresco) cae a
  // una base local nueva construida con el mismo DDL.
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

  // No-op por diseño: el archivo nativo es la verdad y esta instancia lo posee.
  public async ensureFresh(): Promise<void> {
  }

  public async persist(): Promise<void> {
    if (!this.db) return;
    // Todo intento de persist invalida las cachés derivadas, gane o pierda.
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
    if (!result.path) return null;
    return name;
  }

  public getDatabaseForRecovery(): DatabaseHandle | null {
    return this.db;
  }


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
    this.issuedMediaUrls.delete(url);
  }

  public revokeAllMediaUrls(): void {
    this.issuedMediaUrls.clear();
  }

  public getMountedDirectoryName(): string | null {
    return this.mountedDirectory ? this.mountedDirectory.name : null;
  }


  public async getHubLanUrl(): Promise<{ url: string; pairingCode: string } | null> {
    const info = await this.invokeFn('hub_info') as {
      url: string;
      pairing_code: string;
      port: number;
    };
    return { url: info.url, pairingCode: info.pairing_code };
  }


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
      this.hubListenerInstalled = false;
    }
  }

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

  private async listMountedFiles(): Promise<FileEntry[]> {
    if (!this.mountedDirectory) return [];
    const entries = await this.invokeFn('fs_list_directory', {
      path: this.mountedDirectory.path
    }) as FileEntry[];
    return entries.filter((entry) => entry.kind === 'file' && isSupportedMedia(entry.name));
  }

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

export const tauriAdapter = new TauriAdapter();
