/**
 * Mobile implementation of `PlatformAdapter` (Capacitor shell).
 *
 * Two modes, decided once at `openDatabase()` by the hub configuration
 * (design: `docs/capacitor-mobile.md` — mode A, local shell + hub):
 *
 * - **Local mode** (no hub configured): the device is autonomous. The
 *   database is exactly the web one — SQLite WASM + IndexedDB inside
 *   the WebView (a secure context: `https` scheme on Android,
 *   `capacitor://` on iOS) — so the whole database surface delegates
 *   to a composed `WebAdapter`; nothing is reimplemented. What the web
 *   cannot do here is files: the File System Access API does not exist
 *   in either mobile WebView, so directories, file reads and media
 *   URLs resolve through the Filesystem plugin instead (see below).
 * - **Hub mode** (a hub URL is configured in Preferences): the whole
 *   database surface delegates to a `HubAdapter` pointed at that URL —
 *   the PC owns the truth, sync is the whole-database exchange the hub
 *   client already implements, and a 409 surfaces as `StaleWriteError`
 *   ("the hub wins", the conflict rule the mobile design proposes).
 *   Local files/media do not exist in this mode: the hub client throws
 *   the same clear errors as in a browser.
 *
 * Files in local mode: there is no native folder picker in the
 * Filesystem plugin, so `pickDirectory()` mounts the app media folder
 * — `CrossedArts/` inside the device Documents directory, created when
 * missing — and the user fills it with the OS file manager (Android
 * Files / iOS Files). Listing is recursive over the plugin, reads are
 * whole-file bytes, and media URLs are `Filesystem.getUri` +
 * `Capacitor.convertFileSrc` (never persisted, like every platform).
 * Lesson media reuses the shared tiered matcher (`mediaMatch.ts`)
 * against the mounted folder, with the lesson row read from the local
 * database — the same minimum the desktop adapter implements.
 *
 * `writeFile` and `exportPersistedRecovery` write into Documents with
 * the Filesystem plugin in BOTH modes: a DOM download (what the web
 * and hub adapters fall back to) is a no-op inside a WebView, and a
 * save is a local action even when the data came from the hub.
 */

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

/** Media folder the shell mounts, inside the device Documents directory. */
export const CAPACITOR_MEDIA_FOLDER = 'CrossedArts';

/** Which truth the adapter opened against. Null until `openDatabase()`. */
export type CapacitorMode = 'local' | 'hub';

export interface CapacitorAdapterOptions {
  /** Plugin bridge (tests inject fakes). Defaults to the real plugins. */
  plugins?: CapacitorPlugins;
  /** Local-mode delegate. Defaults to a composed `WebAdapter`. */
  local?: PlatformAdapter;
  /** Builds the hub delegate for a configured base URL. */
  createHub?: (baseUrl: string) => PlatformAdapter;
  /** Reads the hub configuration. Defaults to Preferences via plugins. */
  loadConfig?: () => Promise<HubConfig>;
}

/** `a/b/c.mp4` joined onto a mounted folder path, never escaping it. */
function joinMountedPath(mountedPath: string, relativePath: string): string {
  const base = mountedPath.replace(/\/+$/, '');
  const rel = relativePath.replace(/^\/+/, '');
  return `${base}/${rel}`;
}

/** Rejects `..` segments (and empty paths) before any plugin call sees them. */
function isSafeRelativePath(relativePath: string): boolean {
  const segments = relativePath.split('/').filter((s) => s.length > 0 && s !== '.');
  return segments.length > 0 && !segments.some((s) => s === '..');
}

/** Recovery file name, e.g. `crossedarts-recovery-2026-12-09.sqlite`. */
function recoveryFileName(now: Date): string {
  return `crossedarts-recovery-${now.toISOString().slice(0, 10)}.sqlite`;
}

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

  // --- Mode (extra surface for the mobile hub Settings section) ---------

  /** The mode `openDatabase()` resolved, or null before it ran. */
  public getMode(): CapacitorMode | null {
    return this.mode;
  }

  /** The configured hub base URL when in hub mode, else null. */
  public getHubUrl(): string | null {
    return this.mode === 'hub' ? this.hubUrl : null;
  }

  /**
   * Pairs this device with the configured hub: reuses `pairHub()`
   * against the configured base URL (the pairing screen's same-origin
   * POST cannot reach a hub on another origin from the shell). Throws
   * when there is no hub configured or the code was rejected, so the
   * caller can show the failure instead of a false success.
   */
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

  /**
   * Disconnects from the hub: forgets the configured URL (Preferences)
   * and the pairing token. The caller reloads the app afterwards, so
   * the next `openDatabase()` resolves local mode; the in-memory mode
   * is reset here too so a same-session observer never sees a stale
   * hub mode.
   */
  public async disconnectHub(): Promise<void> {
    await clearHubConfig(this.plugins);
    clearHubToken();
    this.mode = null;
    this.hubUrl = null;
    this.hub = null;
  }

  /** The delegate every database call routes to (local until hub mode resolves). */
  private active(): PlatformAdapter {
    return this.mode === 'hub' && this.hub ? this.hub : this.local;
  }

  // --- Database ---------------------------------------------------------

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
    // Native save of the current database (the desktop adapter does
    // the same): a DOM download does nothing inside the WebView.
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

  // --- Files --------------------------------------------------------------

  public supportsDirectoryPick(): boolean {
    // Local mode mounts the app media folder through the Filesystem
    // plugin; hub mode has no local folder at all.
    return this.mode !== 'hub';
  }

  public async pickDirectory(): Promise<DirectoryRef | null> {
    if (this.mode === 'hub') {
      return this.hubDelegate().pickDirectory();
    }
    // No native folder picker exists in the Filesystem plugin: the
    // pick mounts the app media folder (created when missing), which
    // the user fills from the OS file manager.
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
    // A save is a local action in both modes (see the header): the
    // file lands in the device Documents, where the user can share it.
    await this.plugins.fsWriteFile('documents', name, bytes);
  }

  // --- Media --------------------------------------------------------------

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

  public revokeMediaUrl(url: string): void {
    if (this.mode === 'hub') {
      this.hubDelegate().revokeMediaUrl(url);
      return;
    }
    // WebView file URLs are not revocable; forgetting the URL is the
    // whole operation. Unknown URLs are ignored, never revoked blindly.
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

  // --- Desktop hub only -----------------------------------------------------

  public async getHubLanUrl(): Promise<{ url: string; pairingCode: string } | null> {
    // The phone is a hub client, never the hub itself.
    return null;
  }

  // --- Internals ------------------------------------------------------------

  /** The hub delegate, or a clear throw when hub mode was never resolved. */
  private hubDelegate(): PlatformAdapter {
    if (!this.hub) {
      throw new Error('Hub mode is not active on this device.');
    }
    return this.hub;
  }

  /** Converts a mounted-relative path to a playable WebView URL and tracks it. */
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

  /** Media files inside the mounted folder, via one recursive listing. */
  private async listMountedFiles(): Promise<FileEntry[]> {
    if (!this.mountedDirectory) return [];
    const entries = await this.listDirectory({
      kind: 'path',
      name: this.mountedDirectory.name,
      path: this.mountedDirectory.path
    });
    return entries.filter((entry) => entry.kind === 'file' && isSupportedMedia(entry.name));
  }

  /** The lesson's `media_url` / title from the LOCAL database, or null. */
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

/** The adapter the app uses inside the Capacitor shell. */
export const capacitorAdapter = new CapacitorAdapter();
