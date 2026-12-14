
import initSqlJs from 'sql.js';
import type { Database, SqlJsStatic } from 'sql.js';

import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';
import { resolveAppLanguage } from '../i18n/resolveAppLanguage.ts';
import { SCHEMA_SQL, KNOWLEDGE_CONNECTION_UNIQUE_INDEX_SQL } from '../db/schema.ts';
import { getDemoPresetSql } from '../db/demoPresets.ts';
import {
  buildPresetRowIdIndex,
  captureDemoManifest,
  deleteDemoDataRows
} from '../db/demoManifest.ts';
import { isValidSqliteBuffer } from '../db/sqliteBridge.ts';
import { applyMigrationsAndCompleteSchema, validateDatabaseSchema } from '../db/schemaLifecycle.ts';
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
import { MirrorAdapterBase } from './mirrorAdapterBase.ts';
import { base64ToBytes, bytesToBase64, classifyInitError, initFailureMessages, isSafeRelativePath, joinMountedPath } from './adapterShared.ts';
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
export class TauriAdapter extends MirrorAdapterBase implements PlatformAdapter {
  readonly kind = 'tauri' as const;

  private readonly invokeFn: TauriInvokeFn;
  private readonly convertFileSrcFn: TauriConvertFileSrcFn;
  private readonly listenFn: TauriListenFn;

  private persistedRevision = 0;
  private dbPath: string | null = null;
  private mountedDirectory: { name: string; path: string } | null = null;
  private issuedMediaUrls = new Set<string>();
  private hubListenerInstalled = false;
  private hubUnlisten: (() => void) | null = null;

  constructor(options: TauriAdapterOptions = {}) {
    super();
    this.invokeFn = options.invoke ?? invokeTauri;
    this.convertFileSrcFn = options.convertFileSrc ?? convertFileSrcTauri;
    this.listenFn = options.listen ?? listenTauri;
  }


  protected async runOpen(): Promise<void> {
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
      const opened = this.openMirror(SQL, bytes);
      this.db = opened.db;
      // Si la base venía de una versión anterior, openMirror la ha migrado
      // (la retro-marca demo incluida) y validado, como hace el bridge web:
      // el persist sincroniza la migración con el archivo nativo.
      if (opened.migrated) {
        await this.persist();
      }
      this.initState = 'ready';
      this.setStorageState('ready');
      await this.installHubListener();
    } catch (err) {
      this.db = null;
      this.initState = 'failed';
      this.initFailure =
        err instanceof DatabaseInitializationError ? err.failure : classifyInitError(err, adapterLang);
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
  // una base local nueva construida con el mismo DDL. Una base existente pasa el mismo
  // ciclo de vida que en el bridge web: quick_check, migraciones + completar esquema
  // (db/schemaLifecycle.ts) y validación estricta; `migrated` dice si hubo algo que
  // sincronizar con el archivo nativo.
  private openMirror(SQL: SqlJsStatic, bytes: Uint8Array): { db: Database; migrated: boolean } {
    if (bytes.byteLength > 0 && isValidSqliteBuffer(bytes)) {
      const mirror = new SQL.Database(bytes);
      mirror.run('PRAGMA foreign_keys = ON;');
      const integrity = mirror.exec('PRAGMA quick_check;');
      if (integrity.length && integrity[0].values.length && integrity[0].values[0][0] !== 'ok') {
        try { mirror.close(); } catch { /* ya cerrada */ }
        throw new Error(`Integridad SQLite comprometida: ${String(integrity[0].values[0][0])}`);
      }
      const migrated = applyMigrationsAndCompleteSchema(mirror, buildPresetRowIdIndex(SQL));
      validateDatabaseSchema(mirror);
      return { db: mirror, migrated };
    }
    const mirror = new SQL.Database();
    mirror.run('PRAGMA foreign_keys = ON;');
    mirror.run(TAURI_SCHEMA_SQL);
    return { db: mirror, migrated: false };
  }

  public setLanguage(lang: LanguageCode): void {
    adapterLang = lang;
    this.lang = lang;
    setPlatformAdapterLanguage(lang);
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
      // Mismo criterio que la importación del bridge web: sin ninguna tabla
      // conocida no es una base antigua — las migraciones la crearían entera
      // y la validación ya no la distinguiría de una legítima.
      const markers = candidate.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name IN ('learning_resource', 'learning_session', 'note', 'course', 'book', 'lesson')`);
      if (!markers.length || markers[0].values.length === 0) {
        throw new Error('Imported SQLite file does not contain CrossedArts tables (learning_resource missing).');
      }
      // Una copia de una versión anterior se migra y se valida ANTES de
      // adoptarla, y lo que se importa es la base ya migrada.
      applyMigrationsAndCompleteSchema(candidate, buildPresetRowIdIndex(SQL));
      validateDatabaseSchema(candidate);
    } catch (err) {
      try { candidate.close(); } catch { /* already closed */ }
      throw err;
    }
    const migratedBytes = candidate.export();
    candidate.run('PRAGMA foreign_keys = ON;');
    const result = await this.invokeFn('db_import', { data_b64: bytesToBase64(migratedBytes) }) as {
      revision: number;
    };
    try { this.db?.close(); } catch { /* already closed */ }
    this.db = candidate;
    this.persistedRevision = result.revision;
    this.databaseSizeBytes = migratedBytes.byteLength;
    this.dataRevision += 1;
    this.lastPersistedAt = Date.now();
    this.setStorageState('persisted');
  }

  public getRevision(): number {
    return this.persistedRevision;
  }

  public async resetDemo(presetId: DemoPresetId = 'full'): Promise<void> {
    await this.resetWithSql(`${TAURI_SCHEMA_SQL}\n${getDemoPresetSql(presetId)}`, true);
  }

  public async loadDemoPreset(presetId: DemoPresetId = 'full'): Promise<void> {
    return this.resetDemo(presetId);
  }

  public async resetClean(): Promise<void> {
    await this.resetWithSql(TAURI_SCHEMA_SQL, false);
  }

  public async removeDemoData(): Promise<void> {
    const db = this.getDatabase();
    const removed = deleteDemoDataRows(db);
    if (removed > 0) {
      await this.persist();
    }
  }

  public supportsDatabaseReset(): boolean {
    return true;
  }

  private async resetWithSql(sql: string, captureDemo: boolean): Promise<void> {
    const SQL = await this.loadSqlJs();
    const result = await this.invokeFn('db_reset', { sql }) as { revision: number };
    const exported = await this.invokeFn('db_export') as {
      data_b64: string;
      revision: number;
      size_bytes: number;
    };
    const bytes = base64ToBytes(exported.data_b64);
    try { this.db?.close(); } catch { /* already closed */ }
    this.db = this.openMirror(SQL, bytes).db;
    this.persistedRevision = result.revision;
    this.databaseSizeBytes = exported.size_bytes;
    this.dataRevision += 1;
    this.lastPersistedAt = Date.now();
    this.initState = 'ready';
    this.setStorageState('persisted');
    if (captureDemo) {
      // El reset corre en Rust con SQL crudo: la captura del manifiesto se
      // hace sobre el espejo recién adoptado y el persist la sincroniza con
      // el archivo nativo, igual que cualquier otra mutación del espejo.
      captureDemoManifest(this.db);
      await this.persist();
    }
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
      const opened = this.openMirror(SQL, bytes);
      try { this.db.close(); } catch { /* already closed */ }
      this.db = opened.db;
      this.persistedRevision = exported.revision;
      this.databaseSizeBytes = exported.size_bytes;
      this.dataRevision += 1;
      // Un cliente pudo guardar una base de esquema anterior: si el espejo
      // recargado necesitó migración, el persist la aterriza en el archivo
      // nativo (el anfitrión es su dueño).
      if (opened.migrated) {
        await this.persist();
      }
      this.setStorageState('ready');
      this.emitExternalChange();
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
