import initSqlJs from 'sql.js';
import type { Database, SqlJsStatic } from 'sql.js';

import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';
import { resolveAppLanguage } from '../i18n/resolveAppLanguage.ts';
import { isValidSqliteBuffer } from '../db/sqliteBridge.ts';
import { applyMigrationsAndCompleteSchema, validateDatabaseSchema } from '../db/schemaLifecycle.ts';
import { buildPresetRowIdIndex } from '../db/demoManifest.ts';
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
import { MirrorAdapterBase } from './mirrorAdapterBase.ts';
import { classifyInitError, initFailureMessages, isSafeRelativePath } from './adapterShared.ts';
import { isSupportedMedia } from '../services/localMediaService.ts';
import { matchMediaFile } from './mediaMatch.ts';

export const HUB_TOKEN_STORAGE_KEY = 'crossedarts_hub_token';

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

// El fetch por defecto NO puede ser `globalThis.fetch` a secas: guardado
// en una variable o en un campo y llamado después despegado de `window`,
// Chrome/WebKit lo rechazan con «Illegal invocation», porque el fetch
// nativo exige la ventana como receptor (defecto A3: el cliente hub
// moría en su primera petición en navegadores reales). Esta función
// delega en el momento de cada llamada, con el receptor correcto; quien
// inyecta el suyo por `fetchFn` no pasa por aquí.
export function defaultHubFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}

let adapterLang: LanguageCode = resolveAppLanguage();

function hubPairingFailure(detail?: string): DbInitFailure {
  return { ...initFailureMessages(adapterLang)['hub-pairing'], code: 'hub-pairing', detail };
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

export async function pairHub(code: string, options: HubPairOptions = {}): Promise<string | null> {
  const fetchFn = options.fetchFn ?? defaultHubFetch;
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

// Cliente hub: sync de base ENTERA (mismo modelo que export/import). openDatabase =
// GET /api/database a una sql.js en memoria (sin IndexedDB: el PC posee la verdad);
// persist = POST con la revisión base, y un 409 sale como StaleWriteError con la revisión
// del servidor, igual que el CAS web. Sin token (o token no emparejado), openDatabase
// rechaza con DatabaseInitializationError código hub-pairing y la UI pide el código de
// 6 dígitos vía pairHub(). ensureFresh hace polling de GET /api/revision. Los medios
// SÍ se sirven: mediaUrl empareja la lección contra la lista de GET /api/media con el
// mismo matcher compartido que escritorio y móvil, y devuelve la URL de streaming de
// GET /api/media/file/<ruta> con el token en query (las etiquetas <video>/<img> no
// pueden poner la cabecera Authorization; el compromiso está en docs/tauri-hub.md §7).
// Lo que el hub no tiene endpoint para hacer (elegir directorio, leer archivos locales)
// lanza un error claro en vez de devolver una URL muerta.
export class HubAdapter extends MirrorAdapterBase implements PlatformAdapter {
  // kind es web a propósito: PlatformKind no tiene miembro hub (la única extensión de
  // interfaz es el código hub-pairing); quien necesite saberlo mira ese código o el puerto.
  readonly kind = 'web' as const;

  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly storage: HubTokenStorage;

  private serverRevision = 0;
  private stale = false;
  private hasUnsavedStaleEditFlag = false;
  private issuedMediaUrls = new Set<string>();
  private hubMediaRootName: string | null = null;

  constructor(options: HubAdapterOptions = {}) {
    super();
    this.fetchFn = options.fetchFn ?? defaultHubFetch;
    this.baseUrl = options.baseUrl ?? defaultBaseUrl();
    this.storage = options.storage ?? defaultTokenStorage();
  }

  protected async runOpen(): Promise<void> {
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
        // Un fallo al leer la revisión se autocura en el siguiente persist: una base stale da
        // un 409 con la revisión real del servidor.
      } catch {}
      this.initState = 'ready';
      this.setStorageState('ready');
    } catch (err) {
      this.db = null;
      this.initState = 'failed';
      this.initFailure = err instanceof DatabaseInitializationError ? err.failure : classifyInitError(err, adapterLang);
      this.setStorageState(
        this.initFailure.code === 'corrupt-storage' ? 'corrupt-storage' : 'storage-unavailable',
        this.initFailure.detail || this.initFailure.message
      );
      throw err instanceof DatabaseInitializationError ? err : new DatabaseInitializationError(this.initFailure);
    }
  }

  private openMirror(SQL: SqlJsStatic, bytes: Uint8Array): Database {
    if (!isValidSqliteBuffer(bytes)) {
      throw new DatabaseInitializationError({
        ...initFailureMessages(adapterLang)['corrupt-storage'],
        code: 'corrupt-storage',
        detail: translateKey(adapterLang, 'db.badHeader')
      });
    }
    const mirror = new SQL.Database(bytes);
    mirror.run('PRAGMA foreign_keys = ON;');
    const integrity = mirror.exec('PRAGMA quick_check;');
    if (integrity.length && integrity[0].values.length && integrity[0].values[0][0] !== 'ok') {
      const detail = `Hub database failed quick_check: ${String(integrity[0].values[0][0])}`;
      try {
        mirror.close();
      } catch {
        /* already closed */
      }
      throw new DatabaseInitializationError({
        ...initFailureMessages(adapterLang)['corrupt-storage'],
        code: 'corrupt-storage',
        detail
      });
    }
    // El mismo ciclo de vida que el bridge web: una base del hub de una
    // versión anterior se migra y se valida al abrir el espejo, no se
    // arrastra con el esquema viejo. La migración vive en el espejo y
    // aterriza en el hub con el siguiente persist (que exporta el espejo).
    try {
      applyMigrationsAndCompleteSchema(mirror, buildPresetRowIdIndex(SQL));
      validateDatabaseSchema(mirror);
    } catch (err) {
      try {
        mirror.close();
      } catch {
        /* already closed */
      }
      throw err;
    }
    return mirror;
  }

  public setLanguage(lang: LanguageCode): void {
    adapterLang = lang;
    this.lang = lang;
    setPlatformAdapterLanguage(lang);
  }

  public override getDatabase(): DatabaseHandle {
    if (this.stale) {
      throw new DatabaseInitializationError({
        ...initFailureMessages(adapterLang)['stale-other-tab'],
        code: 'stale-other-tab',
        detail: translateKey(adapterLang, 'db.staleTab')
      });
    }
    return super.getDatabase();
  }

  protected override unsavedStaleEditValue(): boolean {
    return this.hasUnsavedStaleEditFlag;
  }

  public async ensureFresh(): Promise<void> {
    if (!this.db) return;
    const token = this.storage.getItem(HUB_TOKEN_STORAGE_KEY);
    if (!token) return;
    let serverRevision: number;
    try {
      serverRevision = await this.fetchRevision(token);
    } catch {
      return;
    }
    if (serverRevision <= this.serverRevision) return;
    try {
      const bytes = await this.fetchDatabase(token);
      const SQL = await this.loadSqlJs();
      const reloaded = this.openMirror(SQL, bytes);
      try {
        this.db.close();
      } catch {
        /* already closed */
      }
      this.db = reloaded;
      this.serverRevision = serverRevision;
      this.databaseSizeBytes = bytes.byteLength;
      this.stale = false;
      this.hasUnsavedStaleEditFlag = false;
      this.dataRevision += 1;
      this.setStorageState('ready');
      this.emitExternalChange();
    } catch (err) {
      console.error('Failed to reload the database from the hub:', err);
    }
  }

  public async persist(): Promise<void> {
    if (!this.db) return;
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
        this.setStorageState('persistence-error', err instanceof Error ? err.message : String(err));
      }
      throw err;
    }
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
    // openMirror ya migró el candidato si venía de una versión anterior:
    // lo que se publica en el hub es la base migrada, no los bytes
    // originales, o espejo y hub quedarían con esquemas distintos.
    const migratedBytes = candidate.export();
    candidate.run('PRAGMA foreign_keys = ON;');
    await this.postAndAdopt(candidate, token, migratedBytes);
  }

  private async postAndAdopt(candidate: Database, token: string, bytes: Uint8Array): Promise<void> {
    try {
      const revision = await this.postDatabase(token, bytes, this.serverRevision);
      try {
        this.db?.close();
      } catch {
        /* already closed */
      }
      this.db = candidate;
      this.serverRevision = revision;
      this.databaseSizeBytes = bytes.byteLength;
      this.dataRevision += 1;
      this.lastPersistedAt = Date.now();
      this.stale = false;
      this.hasUnsavedStaleEditFlag = false;
      this.setStorageState('persisted');
    } catch (err) {
      try {
        candidate.close();
      } catch {
        /* already closed */
      }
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

  // Operaciones destructivas sobre la base: SOLO el anfitrión. Un cliente
  // emparejado no puede cargar presets, quitar la demo ni vaciar la base del
  // PC: la base no es suya. El rechazo es explícito (nunca un no-op silencioso)
  // y la UI además oculta las acciones vía supportsDatabaseReset(). El
  // anfitrión las conserva en su TauriAdapter/WebAdapter locales; el protocolo
  // del hub no cambia: el reemplazo genérico sigue existiendo para import.
  private assertHostDatabaseReset(): never {
    throw new Error(translateKey(adapterLang, 'db.hostOnlyReset'));
  }

  public async resetDemo(_presetId: DemoPresetId = 'full'): Promise<void> {
    this.assertHostDatabaseReset();
  }

  public async loadDemoPreset(_presetId: DemoPresetId = 'full'): Promise<void> {
    this.assertHostDatabaseReset();
  }

  public async resetClean(): Promise<void> {
    this.assertHostDatabaseReset();
  }

  public async removeDemoData(): Promise<void> {
    this.assertHostDatabaseReset();
  }

  public supportsDatabaseReset(): boolean {
    return false;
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

  // Los medios viven en la carpeta del PC: la lista llega de GET /api/media y el
  // archivo se reproduce en streaming desde GET /api/media/file/<ruta>?token=…
  // Mismo flujo que el TauriAdapter (lección → matcher compartido → URL), cambiando
  // el transporte: nunca se devuelve una URL sin comprobar antes que el archivo
  // existe en la lista del hub.
  public async mediaUrl(ref: MediaRef): Promise<string> {
    const token = this.storage.getItem(HUB_TOKEN_STORAGE_KEY);
    if (!token) {
      throw new Error('HubAdapter cannot resolve media: no hub token stored (pair with the hub first).');
    }
    if ('path' in ref) {
      if (!isSafeRelativePath(ref.path)) {
        throw new Error(`Refusing to resolve "${ref.path}": it escapes the hub media folder.`);
      }
      const wanted = ref.path.replace(/^\/+/, '');
      const entries = await this.fetchHubMediaList(token);
      const found = entries.some((entry) => entry.kind === 'file' && entry.relativePath === wanted);
      if (!found) {
        throw new Error(`No file at "${ref.path}" inside the hub media folder.`);
      }
      return this.issueHubMediaUrl(wanted, token);
    }
    const lesson = this.findLessonMedia(ref.lessonId);
    if (!lesson || !lesson.mediaUrl) {
      throw new Error(`No playable local file is linked to lesson ${ref.lessonId}.`);
    }
    const entries = await this.fetchHubMediaList(token);
    const files = entries.filter((entry) => entry.kind === 'file' && isSupportedMedia(entry.name));
    const matched = matchMediaFile(files, lesson);
    if (!matched) {
      throw new Error(`No playable local file is linked to lesson ${ref.lessonId}.`);
    }
    return this.issueHubMediaUrl(matched.relativePath, token);
  }

  public revokeMediaUrl(url: string): void {
    this.issuedMediaUrls.delete(url);
  }

  public revokeAllMediaUrls(): void {
    this.issuedMediaUrls.clear();
  }

  public getMountedDirectoryName(): string | null {
    return this.hubMediaRootName;
  }

  // La lista de medios del hub (GET /api/media), tal cual la sirve el PC; cada
  // llamante filtra lo que necesita, como en los demás adapters. Un 404 es «el PC
  // aún no tiene carpeta de medios elegida» y se dice tal cual; un 401 es token
  // no emparejado.
  private async fetchHubMediaList(token: string): Promise<FileEntry[]> {
    const res = await this.fetchFn(`${this.baseUrl}/api/media`, {
      headers: this.authHeaders(token)
    });
    if (res.status === 401) {
      throw new DatabaseInitializationError(hubPairingFailure('Hub token is not paired.'));
    }
    if (res.status === 404) {
      throw new Error('The hub has no media folder yet: pick the media folder in the desktop app first.');
    }
    if (!res.ok) {
      throw new Error(`Hub media list failed (HTTP ${res.status}).`);
    }
    const body = (await res.json()) as { rootName: string; files: FileEntry[] };
    this.hubMediaRootName = body.rootName;
    return body.files;
  }

  private issueHubMediaUrl(relativePath: string, token: string): string {
    const encodedPath = relativePath
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    const url = `${this.baseUrl}/api/media/file/${encodedPath}?token=${encodeURIComponent(token)}`;
    this.issuedMediaUrls.add(url);
    return url;
  }

  private findLessonMedia(lessonId: string): { id: string; title: string; mediaUrl: string | null } | null {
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

  public async getHubLanUrl(): Promise<{ url: string; pairingCode: string } | null> {
    return null;
  }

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
      } catch {}
      throw new StaleWriteError(serverRevision);
    }
    if (!res.ok) {
      throw new Error(`Hub database upload failed (HTTP ${res.status}).`);
    }
    const body = (await res.json()) as { revision: number };
    return body.revision;
  }
}

export const hubAdapter = new HubAdapter();
