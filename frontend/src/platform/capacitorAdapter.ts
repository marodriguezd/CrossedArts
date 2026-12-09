
import { isSupportedMedia } from '../services/localMediaService.ts';
import type { LanguageCode } from '../i18n/languages.ts';
import type {
  DatabaseHandle,
  DbInitFailure,
  DemoPresetId,
  DirectoryRef,
  FileEntry,
  InitState,
  MediaRef,
  PlatformAdapter,
  StorageStatusReport
} from './platformAdapter.ts';
import { WebAdapter } from './webAdapter.ts';
import { HubAdapter, pairHub } from './hubAdapter.ts';
import { capacitorPlugins, type CapacitorPlugins } from './capacitorPlugins.ts';
import {
  clearHubConfig,
  clearHubToken,
  loadHubConfig,
  type HubConfig
} from './hubConfig.ts';
import { matchMediaFile } from './mediaMatch.ts';

export const CAPACITOR_MEDIA_FOLDER = 'CrossedArts';

export type CapacitorMode = 'local' | 'hub';

export interface CapacitorAdapterOptions {
  plugins?: CapacitorPlugins;
  local?: PlatformAdapter;
  createHub?: (baseUrl: string) => PlatformAdapter;
  loadConfig?: () => Promise<HubConfig>;
}

function joinMountedPath(mountedPath: string, relativePath: string): string {
  const base = mountedPath.replace(/\/+$/, '');
  const rel = relativePath.replace(/^\/+/, '');
  return `${base}/${rel}`;
}

// Rechaza segmentos .. antes de que el plugin los vea: nunca escapar de la carpeta montada.
function isSafeRelativePath(relativePath: string): boolean {
  const segments = relativePath.split('/').filter((s) => s.length > 0 && s !== '.');
  return segments.length > 0 && !segments.some((s) => s === '..');
}

function recoveryFileName(now: Date): string {
  return `crossedarts-recovery-${now.toISOString().slice(0, 10)}.sqlite`;
}

// Adapter Capacitor. El modo se decide una vez en openDatabase() según hubConfig
// (docs/capacitor-mobile.md): sin hub, modo local = la base es exactamente la web
// (SQLite WASM + IndexedDB en el WebView) delegando en un WebAdapter compuesto; con hub,
// TODA la superficie de base delega en HubAdapter y un 409 sale como StaleWriteError
// («el hub gana»). Archivos en local: el plugin Filesystem no tiene selector de
// carpetas, así que pickDirectory() monta la carpeta de media de la app (CrossedArts/ en
// Documents, creada si falta), que el usuario llena con el gestor de archivos del SO;
// URLs vía Filesystem.getUri + Capacitor.convertFileSrc, nunca persistidas. writeFile y
// exportPersistedRecovery escriben en Documents con el plugin en AMBOS modos: una
// descarga DOM es no-op dentro de un WebView, y guardar es una acción local aunque el
// dato venga del hub.
export class CapacitorAdapter implements PlatformAdapter {
  readonly kind = 'capacitor' as const;

  private readonly plugins: CapacitorPlugins;
  private readonly local: PlatformAdapter;
  private readonly createHubFn: (baseUrl: string) => PlatformAdapter;
  private readonly loadConfigFn: () => Promise<HubConfig>;

  private mode: CapacitorMode | null = null;
  private hubUrl: string | null = null;
  private hub: PlatformAdapter | null = null;
  private openPromise: Promise<void> | null = null;
  private mountedDirectory: { name: string; path: string } | null = null;
  private issuedMediaUrls = new Set<string>();

  constructor(options: CapacitorAdapterOptions = {}) {
    this.plugins = options.plugins ?? capacitorPlugins;
    this.local = options.local ?? new WebAdapter();
    this.createHubFn =
      options.createHub ?? ((baseUrl: string) => new HubAdapter({ baseUrl }));
    this.loadConfigFn = options.loadConfig ?? (() => loadHubConfig(this.plugins));
  }


  public getMode(): CapacitorMode | null {
    return this.mode;
  }

  public getHubUrl(): string | null {
    return this.mode === 'hub' ? this.hubUrl : null;
  }

  // Reutiliza pairHub() contra la URL configurada: el POST same-origin de la pantalla de
  // emparejamiento no puede alcanzar un hub en otro origen desde el shell. Lanza si no hay
  // hub configurado o el código fue rechazado: nada de falsos éxitos.
  public async pairWithHub(code: string): Promise<void> {
    const baseUrl = this.hubUrl ?? (await this.loadConfigFn()).hubUrl;
    if (!baseUrl) {
      throw new Error('No hub is configured on this device yet.');
    }
    const token = await pairHub(code, { baseUrl });
    if (!token) {
      throw new Error('The hub did not accept the pairing code.');
    }
  }

  // El llamante recarga la app; el modo en memoria se resetea aquí para que ningún
  // observador de la misma sesión vea un modo hub stale.
  public async disconnectHub(): Promise<void> {
    await clearHubConfig(this.plugins);
    clearHubToken();
    this.mode = null;
    this.hubUrl = null;
    this.hub = null;
  }

  private active(): PlatformAdapter {
    return this.mode === 'hub' && this.hub ? this.hub : this.local;
  }


  public async openDatabase(): Promise<void> {
    if (!this.openPromise) {
      this.openPromise = this.runOpen().finally(() => {
        this.openPromise = null;
      });
    }
    return this.openPromise;
  }

  private async runOpen(): Promise<void> {
    if (this.mode === null) {
      const config = await this.loadConfigFn();
      this.hubUrl = config.hubUrl;
      this.mode = config.hubUrl ? 'hub' : 'local';
      if (this.mode === 'hub' && config.hubUrl) {
        this.hub = this.createHubFn(config.hubUrl);
      }
    }
    await this.active().openDatabase();
  }

  public getInitState(): InitState {
    return this.active().getInitState();
  }

  public getInitFailure(): DbInitFailure | null {
    return this.active().getInitFailure();
  }

  public setLanguage(lang: LanguageCode): void {
    this.local.setLanguage(lang);
    this.hub?.setLanguage(lang);
  }

  public getDatabase(): DatabaseHandle {
    return this.active().getDatabase();
  }

  public async ensureInitialized(): Promise<DatabaseHandle> {
    await this.openDatabase();
    return this.getDatabase();
  }

  public async ensureFresh(): Promise<void> {
    return this.active().ensureFresh();
  }

  public async persist(): Promise<void> {
    return this.active().persist();
  }

  public exportDatabase(): Uint8Array {
    return this.active().exportDatabase();
  }

  public async importDatabase(bytes: Uint8Array): Promise<void> {
    return this.active().importDatabase(bytes);
  }

  public getRevision(): number {
    return this.active().getRevision();
  }

  public getDataRevision(): number {
    return this.active().getDataRevision();
  }

  public onExternalChange(cb: () => void): () => void {
    return this.active().onExternalChange(cb);
  }

  public subscribeStorage(listener: (report: StorageStatusReport) => void): () => void {
    return this.active().subscribeStorage(listener);
  }

  public getStorageReport(): StorageStatusReport {
    return this.active().getStorageReport();
  }

  public async getStorageEstimate(): Promise<{ usage?: number; quota?: number } | null> {
    return this.active().getStorageEstimate();
  }

  public async requestPersistentStorage(): Promise<boolean> {
    return this.active().requestPersistentStorage();
  }

  public async resetDemo(presetId: DemoPresetId = 'full'): Promise<void> {
    return this.active().resetDemo(presetId);
  }

  public async loadDemoPreset(presetId: DemoPresetId = 'full'): Promise<void> {
    return this.active().loadDemoPreset(presetId);
  }

  public async resetClean(): Promise<void> {
    return this.active().resetClean();
  }

  public async exportPersistedRecovery(): Promise<string | null> {
    if (this.active().getInitState() !== 'ready') return null;
    let bytes: Uint8Array;
    try {
      bytes = this.active().exportDatabase();
    } catch {
      return null;
    }
    const name = recoveryFileName(new Date());
    await this.plugins.fsWriteFile('documents', name, bytes);
    return name;
  }

  public getDatabaseForRecovery(): DatabaseHandle | null {
    return this.active().getDatabaseForRecovery();
  }


  public supportsDirectoryPick(): boolean {
    return this.mode !== 'hub';
  }

  public async pickDirectory(): Promise<DirectoryRef | null> {
    if (this.mode === 'hub') {
      return this.hubDelegate().pickDirectory();
    }
    await this.plugins.fsMkdir('documents', CAPACITOR_MEDIA_FOLDER);
    this.mountedDirectory = {
      name: CAPACITOR_MEDIA_FOLDER,
      path: CAPACITOR_MEDIA_FOLDER
    };
    return {
      kind: 'path',
      name: CAPACITOR_MEDIA_FOLDER,
      path: CAPACITOR_MEDIA_FOLDER
    };
  }

  public async listDirectory(dir: DirectoryRef): Promise<FileEntry[]> {
    if (this.mode === 'hub') {
      return this.hubDelegate().listDirectory(dir);
    }
    if (dir.kind !== 'path') {
      throw new Error(
        'CapacitorAdapter cannot list a browser directory handle: native directories are paths.'
      );
    }
    const entries: FileEntry[] = [];
    const walk = async (relativeDir: string): Promise<void> => {
      const level = await this.plugins.fsReaddir(
        'documents',
        relativeDir ? joinMountedPath(dir.path, relativeDir) : dir.path
      );
      for (const entry of level) {
        const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
        entries.push({ name: entry.name, relativePath, kind: entry.kind });
        if (entry.kind === 'directory') await walk(relativePath);
      }
    };
    await walk('');
    return entries;
  }

  public async readFile(entry: FileEntry): Promise<Uint8Array> {
    if (this.mode === 'hub') {
      return this.hubDelegate().readFile(entry);
    }
    if (!this.mountedDirectory) {
      throw new Error('No media directory is mounted: pick a directory before reading files.');
    }
    if (!isSafeRelativePath(entry.relativePath)) {
      throw new Error(`Refusing to read "${entry.relativePath}": it escapes the mounted directory.`);
    }
    return this.plugins.fsReadFile(
      'documents',
      joinMountedPath(this.mountedDirectory.path, entry.relativePath)
    );
  }

  public async writeFile(name: string, bytes: Uint8Array): Promise<void> {
    await this.plugins.fsWriteFile('documents', name, bytes);
  }


  public async mediaUrl(ref: MediaRef): Promise<string> {
    if (this.mode === 'hub') {
      return this.hubDelegate().mediaUrl(ref);
    }
    if (!this.mountedDirectory) {
      throw new Error('No media directory is mounted: pick a directory before resolving media.');
    }
    if ('path' in ref) {
      if (!isSafeRelativePath(ref.path)) {
        throw new Error(`Refusing to resolve "${ref.path}": it escapes the mounted directory.`);
      }
      const wanted = ref.path.replace(/^\/+/, '');
      const files = await this.listMountedFiles();
      const found = files.some((entry) => entry.relativePath === wanted);
      if (!found) {
        throw new Error(`No file at "${ref.path}" inside the mounted media directory.`);
      }
      return this.issueMediaUrl(wanted);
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
    return this.issueMediaUrl(matched.relativePath);
  }

  // Las URL de WebView no son revocables; olvidarlas es toda la operación. Las
  // desconocidas se ignoran, nunca se revocan a ciegas.
  public revokeMediaUrl(url: string): void {
    if (this.mode === 'hub') {
      this.hubDelegate().revokeMediaUrl(url);
      return;
    }
    this.issuedMediaUrls.delete(url);
  }

  public revokeAllMediaUrls(): void {
    if (this.mode === 'hub') {
      this.hubDelegate().revokeAllMediaUrls();
      return;
    }
    this.issuedMediaUrls.clear();
  }

  public getMountedDirectoryName(): string | null {
    if (this.mode === 'hub') return null;
    return this.mountedDirectory ? this.mountedDirectory.name : null;
  }


  public async getHubLanUrl(): Promise<{ url: string; pairingCode: string } | null> {
    return null;
  }


  private hubDelegate(): PlatformAdapter {
    if (!this.hub) {
      throw new Error('Hub mode is not active on this device.');
    }
    return this.hub;
  }

  private async issueMediaUrl(relativePath: string): Promise<string> {
    if (!this.mountedDirectory) {
      throw new Error('No media directory is mounted: pick a directory before resolving media.');
    }
    const uri = await this.plugins.fsGetUri(
      'documents',
      joinMountedPath(this.mountedDirectory.path, relativePath)
    );
    const url = this.plugins.convertFileSrc(uri);
    this.issuedMediaUrls.add(url);
    return url;
  }

  private async listMountedFiles(): Promise<FileEntry[]> {
    if (!this.mountedDirectory) return [];
    const entries = await this.listDirectory({
      kind: 'path',
      name: this.mountedDirectory.name,
      path: this.mountedDirectory.path
    });
    return entries.filter((entry) => entry.kind === 'file' && isSupportedMedia(entry.name));
  }

  private findLessonMedia(
    lessonId: string
  ): { id: string; title: string; mediaUrl: string | null } | null {
    let db: DatabaseHandle;
    try {
      db = this.local.getDatabase();
    } catch {
      return null;
    }
    const res = db.exec('SELECT id, title, media_url FROM lesson WHERE id = ?', [lessonId]);
    if (!res.length || !res[0].values.length) return null;
    const row = res[0].values[0];
    return {
      id: String(row[0]),
      title: String(row[1] ?? ''),
      mediaUrl: row[2] === null ? null : String(row[2])
    };
  }
}

export const capacitorAdapter = new CapacitorAdapter();
