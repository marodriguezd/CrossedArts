import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';
import { resolveAppLanguage } from '../i18n/resolveAppLanguage.ts';
import { DatabaseInitializationError, StaleWriteError, setPlatformAdapterLanguage } from '../platform/platformAdapter.ts';
import type { DbInitFailure, DbInitFailureCode, InitState, StorageState, StorageStatusReport } from '../platform/platformAdapter.ts';
import { classifyInitError, initFailureMessages } from '../platform/adapterShared.ts';
import initSqlJs from 'sql.js';
import type { Database, SqlJsConfig, SqlJsStatic } from 'sql.js';
import { SCHEMA_SQL, KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL } from './schema.ts';
import { applyMigrationsAndCompleteSchema, validateDatabaseSchema } from './schemaLifecycle.ts';
import { SEED_SQL } from './seedDemo.ts';
import { getDemoPresetSql, type DemoPresetId } from './demoPresets.ts';
import {
  buildPresetRowIdIndex,
  captureDemoManifest,
  countDemoRows,
  deleteDemoDataRows,
  listDemoResourceIds
} from './demoManifest.ts';
import { resolveSqliteWasmUrl, deployedSqliteWasmFilename } from './sqliteWasmUrl.ts';

const DB_STORE_NAME = 'crossedarts_sqlite_store';
const DB_KEY = 'current_database_bytes';
const DB_META_KEY = 'coordinator_meta';

// CAS multi-pestaña: la revisión persistida junto al snapshot es la verdad compartida;
// si otra pestaña la avanzó, la escritura local se rechaza en vez de pisar su snapshot.
interface PersistedCoordinatorMeta {
  revision: number;
  lastWriterTabId: string;
  updatedAt: number;
}

let dbLang: LanguageCode = resolveAppLanguage();

export function setDbLanguage(lang: LanguageCode): void {
  dbLang = lang;
  setPlatformAdapterLanguage(lang);
}

export { StaleWriteError, DatabaseInitializationError, setPlatformAdapterLanguage };
export type { StorageState, StorageStatusReport, StorageReport } from '../platform/platformAdapter.ts';
export type { InitState, DbInitFailureCode, DbInitFailure } from '../platform/platformAdapter.ts';

const SQLITE_HEADER_STRING = 'SQLite format 3\0';

export function isValidSqliteBuffer(buffer: ArrayBuffer | Uint8Array): boolean {
  if (!buffer || buffer.byteLength < 16) return false;
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const header = String.fromCharCode(...bytes.slice(0, 16));
  return header === SQLITE_HEADER_STRING;
}

const TAB_ID = `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

class SQLiteBridge {
  private db: Database | null = null;
  private isInitialized = false;
  private inMemoryBytes: Uint8Array | null = null;
  private storageState: StorageState = 'loading';
  private lastPersistedAt: number | null = null;
  private lastError: string | null = null;
  private broadcastChannel: BroadcastChannel | null = null;
  private stateListeners: Set<(report: StorageStatusReport) => void> = new Set();
  // Una sola promesa de init compartida: secuencias en paralelo competían por this.db.
  private initPromise: Promise<Database> | null = null;
  private initState: InitState = 'idle';
  private initFailure: DbInitFailure | null = null;
  private persistedRevision = 0;
  // Avanza en TODO intento de mutación (también si persist falla o no hay IndexedDB): es la
  // invalidación de las cachés derivadas, a diferencia de persistedRevision.
  private dataRevision = 0;
  private lastSeenRevision = 0;
  private remoteRevision = 0;
  private reloadPromise: Promise<void> | null = null;
  private databaseSizeBytes = 0;
  private persistentStorageGranted = false;
  // Conexión IDB reutilizada: un handle por operación filtraba memoria y bloqueaba el deleteDatabase de otras pestañas.
  private idbPromise: Promise<IDBDatabase> | null = null;
  // Cola serializada: dos persists concurrentes leían la misma revisión y el segundo daba un falso StaleWriteError.
  private persistQueue: Promise<void> = Promise.resolve();
  private pendingPersists = 0;
  // Edición en memoria que perdió el CAS: vive hasta el reload; la UI puede ofrecer su copia de respaldo antes.
  private hasUnsavedStaleEdit = false;

  constructor() {
    void this.refreshPersistentStorageState();
    if (typeof window !== 'undefined') {
      // No cerrar con un persist pendiente: abortaría su transacción.
      window.addEventListener('pagehide', () => {
        if (this.pendingPersists === 0) this.closeStorageConnection();
      });
    }
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      try {
        this.broadcastChannel = new BroadcastChannel('crossedarts_storage_coordination');
        this.broadcastChannel.onmessage = (event) => {
          if (event.data?.type === 'DATABASE_MUTATED_ANOTHER_TAB') {
            const revision = Number(event.data.revision) || 0;
            // Ignorar los mensajes propios: bucle de recarga.
            if (event.data.origin === TAB_ID) return;
            this.lastSeenRevision = Math.max(this.lastSeenRevision, revision);
            if (revision > this.persistedRevision) {
              this.remoteRevision = Math.max(this.remoteRevision, revision);
              this.setStorageState('stale-other-tab');
              console.info('[CrossedArts Storage] Otra pestaña guardó una versión más nueva; se recargará antes de la siguiente lectura.');
            }
          }
        };
      } catch (e) {
        console.warn('BroadcastChannel no disponible:', e);
      }
    }
  }

  public getStorageReport(): StorageStatusReport {
    return {
      state: this.storageState,
      hasIndexedDB: this.hasIndexedDB(),
      isPersistentGranted: this.persistentStorageGranted,
      lastPersistedTimestamp: this.lastPersistedAt,
      lastError: this.lastError,
      databaseSizeBytes: this.databaseSizeBytes,
      hasUnsavedStaleEdit: this.hasUnsavedStaleEdit
    };
  }

  private async refreshPersistentStorageState(): Promise<void> {
    const storage = this.storageManager();
    if (!storage || typeof storage.persisted !== 'function') return;
    try {
      this.persistentStorageGranted = await storage.persisted();
      const report = this.getStorageReport();
      for (const listener of this.stateListeners) {
        try { listener(report); } catch { /* listener aislado */ }
      }
    } catch {
      this.persistentStorageGranted = false;
    }
  }

  public subscribeStorage(listener: (report: StorageStatusReport) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.getStorageReport());
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private setStorageState(state: StorageState, error: string | null = null) {
    this.storageState = state;
    this.lastError = error;
    if (state === 'persisted') {
      this.lastPersistedAt = Date.now();
    }
    const report = this.getStorageReport();
    for (const listener of this.stateListeners) {
      try {
        listener(report);
      } catch (err) {
        console.error('Error in storage state listener:', err);
      }
    }
  }

  private async getSqlJsOptions(): Promise<SqlJsConfig> {
    // Resolver contra document.baseURI (la base real desplegada, p. ej. /CrossedArts/) y normalizar
    // al binario desplegado: el build browser de sql.js pide sql-wasm-browser.wasm, que no está en
    // public/; es el mismo binario.
    let initOptions: SqlJsConfig = {
      locateFile: (file: string) =>
        resolveSqliteWasmUrl(deployedSqliteWasmFilename(file), document.baseURI)
    };

    if (typeof window === 'undefined') {
      try {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const wasmPath = path.resolve('public/sql-wasm.wasm');
        if (fs.existsSync(wasmPath)) {
          // La copia evita depender del buffer (posiblemente compartido) que devuelve readFileSync.
          initOptions = { wasmBinary: new Uint8Array(fs.readFileSync(wasmPath)).buffer as ArrayBuffer };
        }
      } catch (err) {
        console.warn('Fallback sql.js options en Node:', err);
      }
    }
    return initOptions;
  }

  public async init(): Promise<Database> {
    if (this.db && this.isInitialized) return this.db;

    if (!this.initPromise) {
      this.initPromise = this.runInit().finally(() => {
        this.initPromise = null;
      });
    }
    return this.initPromise;
  }

  private async runInit(): Promise<Database> {
    this.initState = 'initializing';
    this.initFailure = null;
    this.setStorageState('loading');

    try {
      const options = await this.getSqlJsOptions();
      const SQL: SqlJsStatic = await initSqlJs(options).catch((err) => {
        throw new DatabaseInitializationError(classifyInitError(err, dbLang));
      });

      let savedBytes: Uint8Array | null = null;
      try {
        savedBytes = await this.loadFromStorage();
        const startupMeta = await this.loadPersistedMeta();
        const startupRevision = startupMeta?.revision ?? 0;
        this.persistedRevision = startupRevision;
        this.lastSeenRevision = Math.max(this.lastSeenRevision, startupRevision);
      } catch (err: any) {
        const msg = err?.message || String(err);
        if (msg.toLowerCase().includes('snapshot') || msg.includes('instantánea') || msg.includes('快照')) {
          this.setStorageState('corrupt-storage', msg);
          throw new DatabaseInitializationError({
            ...initFailureMessages(dbLang)['corrupt-storage'],
            code: 'corrupt-storage',
            detail: msg
          });
        }
        // Con IDB presente, un fallo de lectura es terminal: seguir con una base sembrada
        // escribiría la demo encima de la instantánea real.
        this.setStorageState('storage-unavailable', msg || 'IndexedDB no disponible');
        throw new DatabaseInitializationError(classifyInitError(err, dbLang));
      }

      if (savedBytes && savedBytes.byteLength > 0) {
        if (!isValidSqliteBuffer(savedBytes)) {
          this.setStorageState('corrupt-storage', translateKey(dbLang, 'db.corruptStore'));
          throw new DatabaseInitializationError({
            ...initFailureMessages(dbLang)['corrupt-storage'],
            code: 'corrupt-storage',
            detail: translateKey(dbLang, 'db.badHeader')
          });
        }

        let migrated = false;
        try {
          this.db = new SQL.Database(savedBytes);
          this.db.run('PRAGMA foreign_keys = ON;');
          const check = this.db.exec('PRAGMA quick_check;');
          if (check.length && check[0].values.length && check[0].values[0][0] !== 'ok') {
            throw new Error(`Integridad SQLite comprometida: ${String(check[0].values[0][0])}`);
          }
          migrated = applyMigrationsAndCompleteSchema(this.db, this.getPresetRowIdIndex(SQL));
          validateDatabaseSchema(this.db);
        } catch (e: any) {
          try { this.db?.close(); } catch { /* cierre defensivo */ }
          this.db = null;
          const failure = classifyInitError(e, dbLang);
          this.setStorageState(
            failure.code === 'corrupt-storage' ? 'corrupt-storage' : 'storage-unavailable',
            failure.detail || failure.message
          );
          throw new DatabaseInitializationError(failure);
        }
        if (this.db) {
          this.isInitialized = true;
          this.initState = 'ready';
          this.setStorageState('ready');
          if (migrated) {
            try {
              await this.persist();
            } catch (err) {
              console.warn('No se pudo persistir la migración de esquema:', err);
            }
          }
        }
      } else {
        const defaultSeed = typeof window === 'undefined';
        this.db = this.buildFreshDatabase(SQL, defaultSeed);
        this.isInitialized = true;
        this.initState = 'ready';
        this.setStorageState('ready');
        await this.persist();
      }

      return this.db!;
    } catch (err) {
      this.db = null;
      this.isInitialized = false;
      this.initState = 'failed';
      this.initFailure =
        err instanceof DatabaseInitializationError ? err.failure : classifyInitError(err, dbLang);
      this.setStorageState(
        this.initFailure.code === 'corrupt-storage' ? 'corrupt-storage' : 'storage-unavailable',
        this.initFailure.detail || this.initFailure.message
      );
      console.error('[CrossedArts DB] Fallo de inicialización:', this.initFailure.detail || this.initFailure.message);
      throw err instanceof DatabaseInitializationError
        ? err
        : new DatabaseInitializationError(this.initFailure);
    }
  }

  // Secuencia única: primer arranque y «restablecer demo» no pueden divergir.
  private buildFreshDatabase(SQL: SqlJsStatic, withSeed = false, presetId: DemoPresetId = 'full'): Database {
    const db = new SQL.Database();
    db.run('PRAGMA foreign_keys = ON;');
    db.run(SCHEMA_SQL);
    if (withSeed) {
      db.run(getDemoPresetSql(presetId));
      // Toda fila presente ES demo por construcción: el manifiesto se captura
      // aquí, antes de que exista cualquier dato del usuario.
      captureDemoManifest(db);
    }
    db.run(KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL);
    db.run('CREATE INDEX IF NOT EXISTS idx_flashcard_lesson ON flashcard(lesson_id);');
    return db;
  }

  // Índice de ids de los presets para la retro-marca de bases anteriores al
  // manifiesto: construirlo ejecuta los tres presets en bases scratch, así que
  // se calcula una vez por instancia y se reutiliza en init/import/reload.
  private presetRowIdIndex: Map<string, Set<string>> | null = null;

  private getPresetRowIdIndex(SQL: SqlJsStatic): Map<string, Set<string>> {
    if (!this.presetRowIdIndex) {
      this.presetRowIdIndex = buildPresetRowIdIndex(SQL);
    }
    return this.presetRowIdIndex;
  }

  public getInitState(): InitState {
    return this.initState;
  }

  public getInitFailure(): DbInitFailure | null {
    return this.initFailure;
  }

  public async ensureInitialized(): Promise<Database> {
    if (this.db && this.isInitialized) {
      await this.ensureFresh();
      return this.db;
    }
    const db = await this.init();
    await this.ensureFresh();
    return db;
  }

  public async ensureFresh(): Promise<void> {
    if (this.remoteRevision <= this.persistedRevision) return;
    if (!this.reloadPromise) {
      this.reloadPromise = this.reloadFromPeerRevision().finally(() => {
        this.reloadPromise = null;
      });
    }
    return this.reloadPromise;
  }

  private async reloadFromPeerRevision(): Promise<void> {
    const target = this.remoteRevision;
    let bytes: Uint8Array | null = null;
    let effectiveTargetRevision = target;
    try {
      bytes = await this.loadFromStorage();
      const meta = await this.loadPersistedMeta();
      if (meta && meta.revision > this.persistedRevision) {
        effectiveTargetRevision = meta.revision;
      }
    } catch (err) {
      console.warn('[CrossedArts Storage] No se pudo releer IndexedDB tras otra pestaña:', err);
      return;
    }
    if (!bytes || !bytes.length) return;
    // Cabecera inválida con bytes presentes = corrupción del snapshot par, no un fallo
    // transitorio: propagar en vez de quedarse stale para siempre.
    if (!isValidSqliteBuffer(bytes)) {
      this.setStorageState('stale-other-tab', translateKey(dbLang, 'db.badHeader'));
      throw new Error(translateKey(dbLang, 'db.badHeader'));
    }
    if (effectiveTargetRevision !== target && effectiveTargetRevision <= this.persistedRevision) return;

    const options = await this.getSqlJsOptions();
    const SQL = await initSqlJs(options);
    let reloaded: Database | null = null;
    try {
      reloaded = new SQL.Database(bytes);
      reloaded.run('PRAGMA foreign_keys = ON;');
      // Verificar ANTES de adoptar: un reload ciego convertía una base par corrupta o a medio
      // migrar en la verdad de esta pestaña. El fallo conserva la base actual y propaga.
      const integrity = reloaded.exec('PRAGMA quick_check;');
      if (integrity.length && integrity[0].values.length && integrity[0].values[0][0] !== 'ok') {
        throw new Error(`Integridad SQLite comprometida: ${String(integrity[0].values[0][0])}`);
      }
      // Sin ninguna tabla conocida no es una base antigua: SCHEMA_SQL la crearía entera y la
      // validación ya no la distinguiría de una legítima. Misma regla que importDatabase().
      const markers = reloaded.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name IN ('learning_resource', 'learning_session', 'note', 'course', 'book', 'lesson')`);
      if (!markers.length || markers[0].values.length === 0) {
        throw new Error('El snapshot de la otra pestaña no contiene las tablas de CrossedArts (learning_resource ausente).');
      }
      applyMigrationsAndCompleteSchema(reloaded, this.getPresetRowIdIndex(SQL));
      validateDatabaseSchema(reloaded);
    } catch (err) {
      if (reloaded) {
        try { reloaded.close(); } catch { /* ya cerrada */ }
      }
      this.setStorageState('stale-other-tab', err instanceof Error ? err.message : String(err));
      throw err;
    }

    if (this.db) {
      try { this.db.close(); } catch { /* ya cerrado */ }
    }
    this.db = reloaded;
    this.isInitialized = true;
    this.inMemoryBytes = bytes;
    // Toda mutación que persiste invalida las cachés derivadas, gane o pierda el CAS.
    this.dataRevision += 1;
    this.persistedRevision = effectiveTargetRevision;
    this.remoteRevision = 0;
    this.lastSeenRevision = Math.max(this.lastSeenRevision, this.persistedRevision);
    this.hasUnsavedStaleEdit = false;
    this.setStorageState('ready');
    console.info('[CrossedArts Storage] Estado en memoria actualizado tras la escritura de otra pestaña.');
  }

  public getDatabase(): Database {
    if (this.remoteRevision > this.persistedRevision) {
      throw new DatabaseInitializationError({
        ...initFailureMessages(dbLang)['stale-other-tab'],
        code: 'stale-other-tab',
        detail: translateKey(dbLang, 'db.staleTab')
      });
    }
    if (!this.db) {
      if (this.initState === 'failed' || this.initFailure) {
        throw new DatabaseInitializationError(
          this.initFailure || {
            ...initFailureMessages(dbLang).unknown,
            code: 'unknown'
          }
        );
      }
      throw new DatabaseInitializationError({
        ...initFailureMessages(dbLang)['storage-unavailable'],
        code: 'storage-unavailable',
        detail: translateKey(dbLang, 'db.earlyAccess')
      });
    }
    return this.db;
  }

  // SOLO para el respaldo stale: la base en memoria AUNQUE esté stale, porque la edición
  // perdedora vive ahí hasta el reload. Nunca para leer/escribir: eso es getDatabase().
  public getDatabaseForRecovery(): Database | null {
    return this.db;
  }

  private async loadPersistedMeta(): Promise<PersistedCoordinatorMeta | null> {
    if (!this.hasIndexedDB()) return null;
    try {
      const idb = await this.openIDB();
      return await new Promise((resolve, reject) => {
        const tx = idb.transaction(DB_STORE_NAME, 'readonly');
        const req = tx.objectStore(DB_STORE_NAME).get(DB_META_KEY);
        req.onsuccess = () => resolve((req.result as PersistedCoordinatorMeta) || null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }

  private async commitPersistedBytes(bytes: Uint8Array): Promise<void> {
    const nextRevision = this.persistedRevision + 1;
    await this.saveToStorageWithCas(bytes, nextRevision);
    this.inMemoryBytes = bytes;
    this.databaseSizeBytes = bytes.byteLength;
    this.persistedRevision = nextRevision;
    this.lastSeenRevision = Math.max(this.lastSeenRevision, nextRevision);
    this.remoteRevision = 0;
    this.hasUnsavedStaleEdit = false;
    this.setStorageState('persisted');

    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.postMessage({
          type: 'DATABASE_MUTATED_ANOTHER_TAB',
          revision: this.persistedRevision,
          origin: TAB_ID,
          timestamp: Date.now()
        });
      } catch {}
    }
  }

  // CAS: si la revisión persistida ya no es la conocida, abortar SIN tocar los bytes y
  // lanzar StaleWriteError; el snapshot de la otra pestaña queda intacto.
  private async saveToStorageWithCas(bytes: Uint8Array, nextRevision: number): Promise<boolean> {
    if (!this.hasIndexedDB()) {
      await this.saveToStorage(bytes);
      return true;
    }
    const idb = await this.openIDB();
    return new Promise((resolve, reject) => {
      const tx = idb.transaction(DB_STORE_NAME, 'readwrite');
      const store = tx.objectStore(DB_STORE_NAME);
      let committed = false;
      let observedPersistedRevision = 0;

      const casReq = store.get(DB_META_KEY);
      casReq.onsuccess = () => {
        const persistedMeta = (casReq.result as PersistedCoordinatorMeta | undefined) || null;
        const persistedRevision = persistedMeta ? persistedMeta.revision : 0;
        if (persistedRevision !== this.persistedRevision) {
          observedPersistedRevision = persistedRevision;
          committed = false;
          try { tx.abort(); } catch { /* already aborted */ }
          return;
        }
        committed = true;
        store.put(bytes, DB_KEY);
        store.put(
          { revision: nextRevision, lastWriterTabId: TAB_ID, updatedAt: Date.now() } as PersistedCoordinatorMeta,
          DB_META_KEY
        );
      };

      tx.oncomplete = () => resolve(true);
      tx.onabort = () => {
        if (committed) {
          reject(new Error(translateKey(dbLang, 'db.txnAbort')));
        } else {
          reject(new StaleWriteError(observedPersistedRevision));
        }
      };
      tx.onerror = () => reject(tx.error);
    });
  }

  public persist(): Promise<void> {
    if (!this.db) return Promise.resolve();
    this.dataRevision += 1;
    const task = () => this.runPersist();
    const next = this.persistQueue.then(task, task);
    // La cadena nunca queda rechazada: un fallo no debe envenenar los persists siguientes.
    this.persistQueue = next.then(
      () => undefined,
      () => undefined
    );
    this.pendingPersists++;
    void next.then(
      () => { this.pendingPersists = Math.max(0, this.pendingPersists - 1); },
      () => { this.pendingPersists = Math.max(0, this.pendingPersists - 1); }
    );
    return next;
  }

  // getRevision = revisión CAS persistida (compartida). getDataRevision = revisión local:
  // avanza también en escrituras fallidas o sin IDB. Las cachés derivadas usan la local.
  public getRevision(): number {
    return this.persistedRevision;
  }

  public getDataRevision(): number {
    return this.dataRevision;
  }

  private async runPersist(): Promise<void> {
    if (!this.db) return;
    this.setStorageState('persisting');
    try {
      // export() puede resetear los PRAGMA de la conexión.
      const bytes = this.db.export();
      this.db.run('PRAGMA foreign_keys = ON;');
      await this.commitPersistedBytes(bytes);
    } catch (err: any) {
      if (err instanceof StaleWriteError) {
        this.remoteRevision = Math.max(this.remoteRevision, err.persistedRevision);
        this.hasUnsavedStaleEdit = true;
        this.setStorageState('stale-other-tab', err.message);
      } else {
        this.setStorageState('persistence-error', err?.message || 'Error guardando en almacenamiento persistente');
      }
      throw err;
    }
  }
  public async exportPersistedRecovery(): Promise<string | null> {
    const bytes = await this.loadFromStorage();
    if (!bytes || bytes.byteLength === 0 || typeof document === 'undefined') return null;
    const filename = `crossedarts-recovery-${new Date().toISOString().slice(0, 10)}.sqlite`;
    const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/x-sqlite3' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return filename;
  }

  // Guard de todo reemplazo total (reset/import): si otra pestaña va por delante — pista del
  // canal o revisión persistida releída, por si se perdió el mensaje — rechazar ANTES de
  // tocar nada. El CAS de commitPersistedBytes es el respaldo atómico.
  private async assertFreshBeforeReplace(): Promise<void> {
    if (this.remoteRevision > this.persistedRevision) {
      this.setStorageState('stale-other-tab', translateKey(dbLang, 'db.otherTab'));
      throw new StaleWriteError(this.remoteRevision);
    }
    // El canal es solo una pista; el registro persistido manda.
    const meta = await this.loadPersistedMeta();
    if (meta && meta.revision > this.persistedRevision) {
      this.remoteRevision = Math.max(this.remoteRevision, meta.revision);
      this.setStorageState('stale-other-tab', translateKey(dbLang, 'db.otherTab'));
      throw new StaleWriteError(meta.revision);
    }
  }

  // Aquí lo perdido es la intención de reemplazo, no una edición: la base actual queda
  // intacta y hasUnsavedStaleEdit sigue en false.
  private markStaleAfterFailedReplace(err: StaleWriteError): void {
    this.remoteRevision = Math.max(this.remoteRevision, err.persistedRevision);
    this.setStorageState('stale-other-tab', err.message);
  }

  // Intercambiar SOLO tras un commit CAS con éxito: un StaleWriteError deja el estado en
  // memoria exactamente como estaba.
  private async commitReplacement(candidate: Database): Promise<void> {
    try {
      // export() puede resetear los PRAGMA de la conexión.
      const bytes = candidate.export();
      candidate.run('PRAGMA foreign_keys = ON;');
      await this.commitPersistedBytes(bytes);
    } catch (err) {
      try { candidate.close(); } catch { /* ya cerrada */ }
      if (err instanceof StaleWriteError) {
        this.markStaleAfterFailedReplace(err);
      } else {
        this.setStorageState('persistence-error', err instanceof Error ? err.message : 'Error guardando en almacenamiento persistente');
      }
      throw err;
    }
    const previous = this.db;
    this.db = candidate;
    this.isInitialized = true;
    this.initState = 'ready';
    this.dataRevision += 1;
    if (previous) {
      try { previous.close(); } catch { /* ya cerrada */ }
    }
  }

  public async importDatabase(bytes: Uint8Array): Promise<void> {
    if (!isValidSqliteBuffer(bytes)) {
      throw new Error(translateKey(dbLang, 'db.badFileHeader'));
    }
    await this.assertFreshBeforeReplace();

    const options = await this.getSqlJsOptions();
    const SQL = await initSqlJs(options);
    let tempDb: Database | null = null;
    try {
      tempDb = new SQL.Database(bytes);
      tempDb.run('PRAGMA foreign_keys = ON;');
      // Cabecera válida con páginas dañadas se importaría encima de la base buena sin este chequeo.
      const integrity = tempDb.exec('PRAGMA quick_check;');
      if (integrity.length && integrity[0].values.length && integrity[0].values[0][0] !== 'ok') {
        throw new Error(`El archivo SQLite está dañado: ${String(integrity[0].values[0][0])}`);
      }
      // Exigir al menos una tabla conocida (misma regla que en el reload entre pestañas).
      const markers = tempDb.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name IN ('learning_resource', 'learning_session', 'note', 'course', 'book', 'lesson')`);
      if (!markers.length || markers[0].values.length === 0) {
        throw new Error('El archivo SQLite no contiene las tablas de CrossedArts (learning_resource ausente).');
      }
      applyMigrationsAndCompleteSchema(tempDb, this.getPresetRowIdIndex(SQL));
      validateDatabaseSchema(tempDb);

      const candidate = tempDb;
      tempDb = null;
      // No envolver un StaleWriteError en un Error genérico: el llamante debe distinguir
      // un conflicto de un archivo corrupto.
      await this.commitReplacement(candidate);
      this.setStorageState('persisted');
    } catch (err: any) {
      if (tempDb) { try { tempDb.close(); } catch {} }
      if (err instanceof StaleWriteError) throw err;
      throw new Error(err?.message || 'No se pudo importar la base de datos SQLite.');
    }
  }


  public exportDatabase(): Uint8Array {
    if (!this.db) throw new DatabaseInitializationError(this.initFailure || { ...initFailureMessages(dbLang).unknown, code: 'unknown' });
    const bytes = this.db.export();
    this.databaseSizeBytes = bytes.byteLength;
    this.db.run('PRAGMA foreign_keys = ON;');
    return bytes;
  }

  public async resetDemo(presetId: DemoPresetId = 'full'): Promise<void> {
    await this.assertFreshBeforeReplace();
    const options = await this.getSqlJsOptions();
    const SQL = await initSqlJs(options);
    const candidate = this.buildFreshDatabase(SQL, true, presetId);
    await this.commitReplacement(candidate);
  }

  public async loadDemoPreset(presetId: DemoPresetId = 'full'): Promise<void> {
    return this.resetDemo(presetId);
  }

  public async resetClean(): Promise<void> {
    await this.assertFreshBeforeReplace();
    const options = await this.getSqlJsOptions();
    const SQL = await initSqlJs(options);
    const candidate = this.buildFreshDatabase(SQL, false);
    await this.commitReplacement(candidate);
  }

  /**
   * Borrado selectivo de la demo: elimina solo las filas del manifiesto y
   * persiste. getDatabase() ya rechaza si esta pestaña va detrás de otra, así
   * que un borrado sobre estado stale nunca se aplica a ciegas. Sin filas demo
   * no hay nada que persistir.
   */
  public async removeDemoData(): Promise<number> {
    const db = this.getDatabase();
    const removed = deleteDemoDataRows(db);
    if (removed > 0) {
      await this.persist();
    }
    return removed;
  }

  /** Lecturas de solo UI sobre la base en memoria; sin base abierta, vacío. */
  public getDemoResourceIds(): string[] {
    if (!this.db) return [];
    return listDemoResourceIds(this.db);
  }

  public hasDemoData(): boolean {
    if (!this.db) return false;
    return countDemoRows(this.db) > 0;
  }

  public hasIndexedDB(): boolean {
    return typeof indexedDB !== 'undefined';
  }

  // navigator.storage puede existir pero ser parcial: comprobar cada acceso, o un navegador
  // sin Storage Manager lanzaría en vez de informar «sin protección».
  private storageManager(): StorageManager | null {
    if (typeof navigator === 'undefined') return null;
    const storage = (navigator as Navigator & { storage?: StorageManager }).storage;
    return storage ?? null;
  }

  public async requestPersistentStorage(): Promise<boolean> {
    const storage = this.storageManager();
    if (!storage || typeof storage.persist !== 'function') return false;
    try {
      const granted = await storage.persist();
      this.persistentStorageGranted =
        granted || (typeof storage.persisted === 'function' ? await storage.persisted() : false);
      this.setStorageState(this.storageState);
      return this.persistentStorageGranted;
    } catch {
      this.persistentStorageGranted = false;
      return false;
    }
  }

  public async getStorageEstimate(): Promise<{ usage?: number; quota?: number } | null> {
    const storage = this.storageManager();
    if (!storage || typeof storage.estimate !== 'function') return null;
    try {
      const est = await storage.estimate();
      return { usage: est.usage, quota: est.quota };
    } catch {
      return null;
    }
  }

  // Si otra pestaña actualiza el esquema y cierra este handle, el siguiente llamante reabre
  // en vez de reutilizar una conexión muerta. Un open fallido nunca se memoiza.
  private openIDB(): Promise<IDBDatabase> {
    if (this.idbPromise) return this.idbPromise;

    const opening = this.openIDBConnection();
    this.idbPromise = opening;
    opening.then(
      (idb) => {
        try {
          idb.onclose = () => {
            if (this.idbPromise === opening) this.idbPromise = null;
          };
        } catch {
        }
      },
      () => {
        if (this.idbPromise === opening) this.idbPromise = null;
      }
    );
    return opening;
  }

  private openIDBConnection(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('CrossedArts_IDB', 1);
      req.onupgradeneeded = () => {
        const idb = req.result;
        if (!idb.objectStoreNames.contains(DB_STORE_NAME)) {
          idb.createObjectStore(DB_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  public closeStorageConnection(): void {
    const pending = this.idbPromise;
    this.idbPromise = null;
    if (!pending) return;
    pending
      .then((idb) => {
        try {
          idb.close();
        } catch {
        }
      })
      .catch(() => {
      });
  }

  private async saveToStorage(bytes: Uint8Array): Promise<void> {
    if (!this.hasIndexedDB()) {
      this.inMemoryBytes = bytes;
      return;
    }
    const idb = await this.openIDB();
    return new Promise((resolve, reject) => {
      const tx = idb.transaction(DB_STORE_NAME, 'readwrite');
      tx.objectStore(DB_STORE_NAME).put(bytes, DB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  private async loadFromStorage(): Promise<Uint8Array | null> {
    if (!this.hasIndexedDB()) {
      return this.inMemoryBytes;
    }
    const idb = await this.openIDB();
    return new Promise((resolve, reject) => {
      const tx = idb.transaction(DB_STORE_NAME, 'readonly');
      const req = tx.objectStore(DB_STORE_NAME).get(DB_KEY);
      req.onsuccess = () => {
        const res = req.result;
        if (!res) {
          resolve(null);
          return;
        }
        if (res instanceof Uint8Array) {
          resolve(res);
        } else if (res instanceof ArrayBuffer) {
          resolve(new Uint8Array(res));
        } else if (ArrayBuffer.isView(res)) {
          resolve(new Uint8Array(res.buffer, res.byteOffset, res.byteLength));
        } else {
          reject(new Error(translateKey(dbLang, 'db.badSnapshot')));
        }
      };
      req.onerror = () => reject(req.error);
    });
  }
}

export const dbBridge = new SQLiteBridge();
