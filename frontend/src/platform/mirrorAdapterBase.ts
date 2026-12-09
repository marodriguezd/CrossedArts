import initSqlJs from 'sql.js';
import type { Database, SqlJsStatic } from 'sql.js';

import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';
import { resolveAppLanguage } from '../i18n/resolveAppLanguage.ts';
import { deployedSqliteWasmFilename, resolveSqliteWasmUrl } from '../db/sqliteWasmUrl.ts';
import {
  DatabaseInitializationError,
  type DatabaseHandle,
  type DbInitFailure,
  type InitState,
  type StorageState,
  type StorageStatusReport
} from './platformAdapter.ts';
import { initFailureMessages } from './adapterShared.ts';

// Superficie común de los adapters con espejo sql.js (hub y Tauri): ambos poseen
// una copia local de la base, comparten el ciclo de inicialización, el informe
// de almacenamiento y los listeners; difieren en cómo se abre y se persiste el
// espejo (runOpen/persist propios) y en su transporte.
export abstract class MirrorAdapterBase {
  protected db: Database | null = null;
  protected initPromise: Promise<void> | null = null;
  protected initState: InitState = 'idle';
  protected initFailure: DbInitFailure | null = null;
  protected storageState: StorageState = 'loading';
  protected lastError: string | null = null;
  protected lastPersistedAt: number | null = null;
  protected dataRevision = 0;
  protected databaseSizeBytes = 0;
  protected storageListeners = new Set<(report: StorageStatusReport) => void>();
  protected externalChangeListeners = new Set<() => void>();
  protected lang: LanguageCode = resolveAppLanguage();

  protected abstract runOpen(): Promise<void>;

  public async openDatabase(): Promise<void> {
    if (this.db) return;
    if (!this.initPromise) {
      this.initPromise = this.runOpen().finally(() => {
        this.initPromise = null;
      });
    }
    return this.initPromise;
  }

  protected async loadSqlJs(): Promise<SqlJsStatic> {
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

  public getDatabase(): DatabaseHandle {
    if (!this.db) {
      if (this.initState === 'failed' || this.initFailure) {
        throw new DatabaseInitializationError(
          this.initFailure || { ...initFailureMessages(this.lang).unknown, code: 'unknown' }
        );
      }
      throw new DatabaseInitializationError({
        ...initFailureMessages(this.lang)['storage-unavailable'],
        code: 'storage-unavailable',
        detail: translateKey(this.lang, 'db.earlyAccess')
      });
    }
    return this.db;
  }

  public async ensureInitialized(): Promise<DatabaseHandle> {
    await this.openDatabase();
    return this.getDatabase();
  }

  public exportDatabase(): Uint8Array {
    const db = this.getDatabase();
    const bytes = db.export();
    this.databaseSizeBytes = bytes.byteLength;
    db.run('PRAGMA foreign_keys = ON;');
    return bytes;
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

  protected unsavedStaleEditValue(): boolean {
    return false;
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
      hasUnsavedStaleEdit: this.unsavedStaleEditValue()
    };
  }

  public async getStorageEstimate(): Promise<{ usage?: number; quota?: number } | null> {
    return { usage: this.databaseSizeBytes, quota: undefined };
  }

  public async requestPersistentStorage(): Promise<boolean> {
    return true;
  }

  protected setStorageState(state: StorageState, error: string | null = null): void {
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

  protected emitExternalChange(): void {
    for (const cb of this.externalChangeListeners) {
      try {
        cb();
      } catch (err) {
        console.error('Error in external-change listener:', err);
      }
    }
  }
}
