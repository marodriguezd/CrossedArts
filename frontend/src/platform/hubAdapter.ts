/**
 * Hub-client implementation of `PlatformAdapter`: the phone / tablet
 * browser talking to the desktop hub over `fetch`.
 *
 * Whole-database sync, same model as export/import: `openDatabase()`
 * does `GET /api/database` and loads the bytes into an in-memory sql.js
 * database (no IndexedDB here — the hub PC owns the truth), and
 * `persist()` does `POST /api/database` with the base revision the
 * client opened. A `409` means the hub moved under this client and
 * surfaces as `StaleWriteError` carrying the server revision, exactly
 * like the web CAS conflict.
 *
 * Pairing: the token lives in `localStorage` under
 * `HUB_TOKEN_STORAGE_KEY`. When there is no token, or the hub says the
 * token is not paired, `openDatabase()` rejects with
 * `DatabaseInitializationError` code `hub-pairing` (the one interface
 * extension of this step) and the pairing UI asks for the 6-digit code
 * and calls `pairHub()` below, which stores the token. The message for
 * that code reuses the generic `db.initFail` key until the UI agent
 * adds a dedicated `hub.*` key; the code itself is what the UI keys on.
 *
 * Everything else runs against the in-memory database, same pattern as
 * the web bridge minus local persistence: `getDataRevision()` advances
 * on every `persist()` attempt and on every whole-database replacement
 * / reload; `ensureFresh()` polls `GET /api/revision` and reloads when
 * the hub is ahead.
 *
 * What the hub client cannot do (no endpoint for it in the contract):
 * pick a media directory, read local files, or resolve lesson media —
 * those throw a clear error instead of returning a dead URL. Media
 * streaming from the hub is a later step. `getHubLanUrl()` returns
 * null: this client is already on the hub.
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
  DatabaseInitializationError,
  StaleWriteError,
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

/** Where the pairing token is kept (same key the pairing UI writes). */
export const HUB_TOKEN_STORAGE_KEY = 'crossedarts_hub_token';

/** Minimal storage surface: the real `localStorage`, or an in-memory map in tests. */
export interface HubTokenStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultTokenStorage(): HubTokenStorage {
  if (typeof localStorage !== 'undefined') return localStorage;
  const memory = new Map<string, string>();
  return {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => {
      memory.set(key, value);
    },
    removeItem: (key: string) => {
      memory.delete(key);
    }
  };
}

/** Full DDL for a locally built fresh database (schema + dependent indexes). */
const HUB_FRESH_SQL = [
  SCHEMA_SQL,
  KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL,
  'CREATE INDEX IF NOT EXISTS idx_flashcard_lesson ON flashcard(lesson_id);'
].join('\n');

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

function hubPairingFailure(detail?: string): DbInitFailure {
  return { ...initFailureMessages()['hub-pairing'], code: 'hub-pairing', detail };
}

function recoveryFileName(now: Date): string {
  return `crossedarts-recovery-${now.toISOString().replace(/[:.]/g, '-')}.sqlite`;
}

export interface HubAdapterOptions {
  fetchFn?: typeof fetch;
  baseUrl?: string;
  storage?: HubTokenStorage;
}

export interface HubPairOptions {
  fetchFn?: typeof fetch;
  baseUrl?: string;
  storage?: HubTokenStorage;
}

/**
 * Pairs this device with a hub: `POST /api/pair` with the 6-digit code
 * from the desktop app. On success stores the token and returns it;
 * returns null when the code is wrong (401). The pairing UI calls this,
 * then `openDatabase()`.
 */
export async function pairHub(code: string, options: HubPairOptions = {}): Promise<string | null> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const baseUrl = options.baseUrl ?? defaultBaseUrl();
  const storage = options.storage ?? defaultTokenStorage();
  const res = await fetchFn(`${baseUrl}/api/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code })
  });
  if (res.status === 401) return null;
  if (!res.ok) {
    throw new Error(`Pairing with the hub failed (HTTP ${res.status}).`);
  }
  const body = (await res.json()) as { token: string };
  storage.setItem(HUB_TOKEN_STORAGE_KEY, body.token);
  return body.token;
}

function defaultBaseUrl(): string {
  if (typeof window !== 'undefined') return window.location.origin;
  return '';
}

export class HubAdapter implements PlatformAdapter {
  /**
   * The hub client runs in a browser, so its kind is `web`: the
   * `PlatformKind` union has no `hub` member (deliberately — the only
   * interface extension of this step is the `hub-pairing` failure
   * code). Callers that need to know this client is on a hub look at
   * the `hub-pairing` failure or at the port, never at `kind`.
   */
  readonly kind = 'web' as const;

  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly storage: HubTokenStorage;

  private db: Database | null = null;
  private initPromise: Promise<void> | null = null;
  private initState: InitState = 'idle';
  private initFailure: DbInitFailure | null = null;
  private storageState: StorageState = 'loading';
  private lastError: string | null = null;
  private lastPersistedAt: number | null = null;
  /** Revision the server reported last (the base for the next POST). */
  private serverRevision = 0;
  private dataRevision = 0;
  private databaseSizeBytes = 0;
  private stale = false;
  private hasUnsavedStaleEditFlag = false;
  private storageListeners = new Set<(report: StorageStatusReport) => void>();
  private externalChangeListeners = new Set<() => void>();

  constructor(options: HubAdapterOptions = {}) {
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.baseUrl = options.baseUrl ?? defaultBaseUrl();
    this.storage = options.storage ?? defaultTokenStorage();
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
      const token = this.storage.getItem(HUB_TOKEN_STORAGE_KEY);
      if (!token) {
        throw new DatabaseInitializationError(hubPairingFailure('No hub token stored.'));
      }
      const status = await this.getStatus(token);
      if (!status.paired) {
        throw new DatabaseInitializationError(hubPairingFailure('Hub token is not paired.'));
      }
      this.serverRevision = status.revision;
      const bytes = await this.fetchDatabase(token);
      const SQL = await this.loadSqlJs();
      this.db = this.openMirror(SQL, bytes);
      this.databaseSizeBytes = bytes.byteLength;
      this.stale = false;
      this.hasUnsavedStaleEditFlag = false;
      try {
        this.serverRevision = await this.fetchRevision(token);
      } catch {
        // The database is already loaded; a failed revision read
        // self-heals on the next persist (a stale base yields a 409
        // carrying the real server revision).
      }
      this.initState = 'ready';
      this.setStorageState('ready');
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

  private openMirror(SQL: SqlJsStatic, bytes: Uint8Array): Database {
    if (!isValidSqliteBuffer(bytes)) {
      throw new DatabaseInitializationError({
        ...initFailureMessages()['corrupt-storage'],
        code: 'corrupt-storage',
        detail: translateKey(adapterLang, 'db.badHeader')
      });
    }
    const mirror = new SQL.Database(bytes);
    mirror.run('PRAGMA foreign_keys = ON;');
    const integrity = mirror.exec('PRAGMA quick_check;');
    if (integrity.length && integrity[0].values.length && integrity[0].values[0][0] !== 'ok') {
      const detail = `Hub database failed quick_check: ${String(integrity[0].values[0][0])}`;
      try { mirror.close(); } catch { /* already closed */ }
      throw new DatabaseInitializationError({
        ...initFailureMessages()['corrupt-storage'],
        code: 'corrupt-storage',
        detail
      });
    }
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
    if (this.stale) {
      throw new DatabaseInitializationError({
        ...initFailureMessages()['stale-other-tab'],
        code: 'stale-other-tab',
        detail: translateKey(adapterLang, 'db.staleTab')
      });
    }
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
    if (!this.db) return;
    const token = this.storage.getItem(HUB_TOKEN_STORAGE_KEY);
    if (!token) return;
    let serverRevision: number;
    try {
      serverRevision = await this.fetchRevision(token);
    } catch {
      // Transient network failure: keep serving the loaded database
      // rather than breaking reads over a hiccup.
      return;
    }
    if (serverRevision <= this.serverRevision) return;
    try {
      const bytes = await this.fetchDatabase(token);
      const SQL = await this.loadSqlJs();
      const reloaded = this.openMirror(SQL, bytes);
      try { this.db.close(); } catch { /* already closed */ }
      this.db = reloaded;
      this.serverRevision = serverRevision;
      this.databaseSizeBytes = bytes.byteLength;
      this.stale = false;
      this.hasUnsavedStaleEditFlag = false;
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
      console.error('Failed to reload the database from the hub:', err);
    }
  }

  public async persist(): Promise<void> {
    if (!this.db) return;
    // Every persist attempt invalidates derived caches, win or lose.
    this.dataRevision += 1;
    const token = this.storage.getItem(HUB_TOKEN_STORAGE_KEY);
    if (!token) {
      throw new DatabaseInitializationError(hubPairingFailure('No hub token stored.'));
    }
    this.setStorageState('persisting');
    try {
      const bytes = this.db.export();
      this.db.run('PRAGMA foreign_keys = ON;');
      const revision = await this.postDatabase(token, bytes, this.serverRevision);
      this.serverRevision = revision;
      this.databaseSizeBytes = bytes.byteLength;
      this.lastPersistedAt = Date.now();
      this.setStorageState('persisted');
    } catch (err) {
      if (err instanceof StaleWriteError) {
        this.stale = true;
        this.hasUnsavedStaleEditFlag = true;
        this.setStorageState('stale-other-tab', err.message);
      } else {
        this.setStorageState(
          'persistence-error',
          err instanceof Error ? err.message : String(err)
        );
      }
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
    const token = this.storage.getItem(HUB_TOKEN_STORAGE_KEY);
    if (!token) {
      throw new DatabaseInitializationError(hubPairingFailure('No hub token stored.'));
    }
    const SQL = await this.loadSqlJs();
    const candidate = this.openMirror(SQL, bytes);
    try {
      const revision = await this.postDatabase(token, bytes, this.serverRevision);
      try { this.db?.close(); } catch { /* already closed */ }
      this.db = candidate;
      this.serverRevision = revision;
      this.databaseSizeBytes = bytes.byteLength;
      this.dataRevision += 1;
      this.lastPersistedAt = Date.now();
      this.stale = false;
      this.hasUnsavedStaleEditFlag = false;
      this.setStorageState('persisted');
    } catch (err) {
      try { candidate.close(); } catch { /* already closed */ }
      if (err instanceof StaleWriteError) {
        this.stale = true;
        this.hasUnsavedStaleEditFlag = true;
        this.setStorageState('stale-other-tab', err.message);
      }
      throw err;
    }
  }

  public getRevision(): number {
    return this.serverRevision;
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
      hasUnsavedStaleEdit: this.hasUnsavedStaleEditFlag
    };
  }

  public async getStorageEstimate(): Promise<{ usage?: number; quota?: number } | null> {
    return { usage: this.databaseSizeBytes, quota: undefined };
  }

  public async requestPersistentStorage(): Promise<boolean> {
    // The hub server persists the database file itself.
    return true;
  }

  public async resetDemo(presetId: DemoPresetId = 'full'): Promise<void> {
    await this.replaceWithSql(`${HUB_FRESH_SQL}\n${getDemoPresetSql(presetId)}`);
  }

  public async loadDemoPreset(presetId: DemoPresetId = 'full'): Promise<void> {
    return this.resetDemo(presetId);
  }

  public async resetClean(): Promise<void> {
    await this.replaceWithSql(HUB_FRESH_SQL);
  }

  private async replaceWithSql(sql: string): Promise<void> {
    const token = this.storage.getItem(HUB_TOKEN_STORAGE_KEY);
    if (!token) {
      throw new DatabaseInitializationError(hubPairingFailure('No hub token stored.'));
    }
    const SQL = await this.loadSqlJs();
    const candidate = new SQL.Database();
    candidate.run('PRAGMA foreign_keys = ON;');
    candidate.run(sql);
    const bytes = candidate.export();
    try {
      const revision = await this.postDatabase(token, bytes, this.serverRevision);
      try { this.db?.close(); } catch { /* already closed */ }
      this.db = candidate;
      this.serverRevision = revision;
      this.databaseSizeBytes = bytes.byteLength;
      this.dataRevision += 1;
      this.lastPersistedAt = Date.now();
      this.stale = false;
      this.hasUnsavedStaleEditFlag = false;
      this.setStorageState('persisted');
    } catch (err) {
      try { candidate.close(); } catch { /* already closed */ }
      if (err instanceof StaleWriteError) {
        this.stale = true;
        this.hasUnsavedStaleEditFlag = true;
        this.setStorageState('stale-other-tab', err.message);
      }
      throw err;
    }
  }

  public async exportPersistedRecovery(): Promise<string | null> {
    if (!this.db) return null;
    const token = this.storage.getItem(HUB_TOKEN_STORAGE_KEY);
    if (!token) return null;
    if (typeof document === 'undefined' || typeof window === 'undefined') return null;
    let bytes: Uint8Array;
    try {
      bytes = await this.fetchDatabase(token);
    } catch {
      return null;
    }
    const name = recoveryFileName(new Date());
    const blob = new Blob([bytes.slice().buffer as ArrayBuffer], {
      type: 'application/x-sqlite3'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return name;
  }

  public getDatabaseForRecovery(): DatabaseHandle | null {
    return this.db;
  }

  // --- Files --------------------------------------------------------------

  public supportsDirectoryPick(): boolean {
    return false;
  }

  public async pickDirectory(): Promise<DirectoryRef | null> {
    throw new Error('HubAdapter cannot pick a directory: the hub client has no local media folder.');
  }

  public async listDirectory(_dir: DirectoryRef): Promise<FileEntry[]> {
    throw new Error('HubAdapter cannot list a directory: the hub client has no local media folder.');
  }

  public async readFile(_entry: FileEntry): Promise<Uint8Array> {
    throw new Error('HubAdapter cannot read a file: the hub client has no local media folder.');
  }

  public async writeFile(name: string, bytes: Uint8Array): Promise<void> {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      throw new Error('writeFile needs a browser document: no save target exists here.');
    }
    const blob = new Blob([bytes.slice().buffer as ArrayBuffer], {
      type: 'application/octet-stream'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // --- Media --------------------------------------------------------------

  public async mediaUrl(_ref: MediaRef): Promise<string> {
    // No hub endpoint serves media yet: never return a dead URL.
    throw new Error('HubAdapter cannot resolve media: the hub does not serve media files yet.');
  }

  public revokeMediaUrl(_url: string): void {
    // This adapter never issues a media URL, so there is nothing to revoke.
  }

  public revokeAllMediaUrls(): void {
    // This adapter never issues a media URL, so there is nothing to revoke.
  }

  public getMountedDirectoryName(): string | null {
    return null;
  }

  // --- Desktop hub only -----------------------------------------------------

  public async getHubLanUrl(): Promise<{ url: string; pairingCode: string } | null> {
    return null;
  }

  // --- Hub HTTP -------------------------------------------------------------

  private authHeaders(token: string): Record<string, string> {
    return { Authorization: `Bearer ${token}` };
  }

  private async getStatus(token: string): Promise<{ revision: number; paired: boolean }> {
    const res = await this.fetchFn(`${this.baseUrl}/api/status`, {
      headers: this.authHeaders(token)
    });
    if (res.status === 401) return { revision: 0, paired: false };
    if (!res.ok) {
      throw new Error(`Hub status check failed (HTTP ${res.status}).`);
    }
    const body = (await res.json()) as { revision: number; paired: boolean };
    return { revision: body.revision, paired: body.paired };
  }

  private async fetchRevision(token: string): Promise<number> {
    const res = await this.fetchFn(`${this.baseUrl}/api/revision`, {
      headers: this.authHeaders(token)
    });
    if (res.status === 401) {
      throw new DatabaseInitializationError(hubPairingFailure('Hub token is not paired.'));
    }
    if (!res.ok) {
      throw new Error(`Hub revision check failed (HTTP ${res.status}).`);
    }
    const body = (await res.json()) as { revision: number };
    return body.revision;
  }

  private async fetchDatabase(token: string): Promise<Uint8Array> {
    const res = await this.fetchFn(`${this.baseUrl}/api/database`, {
      headers: this.authHeaders(token)
    });
    if (res.status === 401) {
      throw new DatabaseInitializationError(hubPairingFailure('Hub token is not paired.'));
    }
    if (!res.ok) {
      throw new Error(`Hub database download failed (HTTP ${res.status}).`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  /**
   * Uploads whole-database bytes. Returns the new server revision, or
   * rejects with `StaleWriteError` (carrying the server revision) on a
   * 409, exactly like the web CAS conflict.
   */
  private async postDatabase(token: string, bytes: Uint8Array, baseRevision: number): Promise<number> {
    const res = await this.fetchFn(`${this.baseUrl}/api/database`, {
      method: 'POST',
      headers: {
        ...this.authHeaders(token),
        'Content-Type': 'application/x-sqlite3',
        'X-Hub-Base-Revision': String(baseRevision)
      },
      body: bytes as unknown as BodyInit
    });
    if (res.status === 401) {
      throw new DatabaseInitializationError(hubPairingFailure('Hub token is not paired.'));
    }
    if (res.status === 409) {
      let serverRevision = baseRevision;
      try {
        const body = (await res.json()) as { revision: number };
        serverRevision = body.revision;
      } catch {
        // Keep the base revision when the server sends no usable body.
      }
      throw new StaleWriteError(serverRevision);
    }
    if (!res.ok) {
      throw new Error(`Hub database upload failed (HTTP ${res.status}).`);
    }
    const body = (await res.json()) as { revision: number };
    return body.revision;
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
}

/** The adapter the app uses when served by the hub (port 18731). */
export const hubAdapter = new HubAdapter();
