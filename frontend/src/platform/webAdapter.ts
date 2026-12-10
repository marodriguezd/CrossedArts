
import { dbBridge, setDbLanguage } from '../db/sqliteBridge.ts';
import { localMediaService } from '../services/localMediaService.ts';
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

interface SavePickerWindow {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
  }) => Promise<FileSystemFileHandle>;
}

// Composición, no reescritura: envuelve dbBridge (dueño de init/CAS/persist/IndexedDB/
// BroadcastChannel) y localMediaService (dueño del estado File System Access). Nada de
// almacenamiento ni media se reimplementa aquí; lo que web no puede hacer, lo dice
// (getHubLanUrl devuelve null, listDirectory rechaza refs por path).
export class WebAdapter implements PlatformAdapter {
  readonly kind = 'web' as const;

  private mountedDirectory: DirectoryRef | null = null;
  private pathObjectUrls = new Set<string>();
  private lessonUrlByObjectUrl = new Map<string, string>();


  public async openDatabase(): Promise<void> {
    await dbBridge.init();
  }

  public getInitState(): InitState {
    return dbBridge.getInitState();
  }

  public getInitFailure(): DbInitFailure | null {
    return dbBridge.getInitFailure();
  }

  public setLanguage(lang: LanguageCode): void {
    setDbLanguage(lang);
  }

  public getDatabase(): DatabaseHandle {
    return dbBridge.getDatabase();
  }

  public async ensureInitialized(): Promise<DatabaseHandle> {
    return dbBridge.ensureInitialized();
  }

  public async ensureFresh(): Promise<void> {
    await dbBridge.ensureFresh();
  }

  public async persist(): Promise<void> {
    await dbBridge.persist();
  }

  public exportDatabase(): Uint8Array {
    return dbBridge.exportDatabase();
  }

  public async importDatabase(bytes: Uint8Array): Promise<void> {
    await dbBridge.importDatabase(bytes);
  }

  public getRevision(): number {
    return dbBridge.getRevision();
  }

  public getDataRevision(): number {
    return dbBridge.getDataRevision();
  }

  // Disparar solo en la TRANSICIÓN a stale-other-tab. subscribeStorage llama
  // inmediatamente con el report actual: capturar primero el estado inicial, o una
  // pestaña ya stale dispararía en falso al suscribirse.
  public onExternalChange(cb: () => void): () => void {
    let lastState = dbBridge.getStorageReport().state;
    return dbBridge.subscribeStorage((report) => {
      const previous = lastState;
      lastState = report.state;
      if (report.state === 'stale-other-tab' && previous !== 'stale-other-tab') {
        cb();
      }
    });
  }

  public subscribeStorage(listener: (report: StorageStatusReport) => void): () => void {
    return dbBridge.subscribeStorage(listener);
  }

  public getStorageReport(): StorageStatusReport {
    return dbBridge.getStorageReport();
  }

  public async getStorageEstimate(): Promise<{ usage?: number; quota?: number } | null> {
    return dbBridge.getStorageEstimate();
  }

  public async requestPersistentStorage(): Promise<boolean> {
    return dbBridge.requestPersistentStorage();
  }

  public async resetDemo(presetId: DemoPresetId = 'full'): Promise<void> {
    await dbBridge.resetDemo(presetId);
  }

  public async loadDemoPreset(presetId: DemoPresetId = 'full'): Promise<void> {
    await dbBridge.loadDemoPreset(presetId);
  }

  public async resetClean(): Promise<void> {
    await dbBridge.resetClean();
  }

  public async removeDemoData(): Promise<void> {
    await dbBridge.removeDemoData();
  }

  public supportsDatabaseReset(): boolean {
    return true;
  }

  public async exportPersistedRecovery(): Promise<string | null> {
    return dbBridge.exportPersistedRecovery();
  }

  public getDatabaseForRecovery(): DatabaseHandle | null {
    return dbBridge.getDatabaseForRecovery();
  }


  public supportsDirectoryPick(): boolean {
    return localMediaService.isSupported();
  }

  public async pickDirectory(): Promise<DirectoryRef | null> {
    const handle = await localMediaService.pickDirectoryHandle();
    if (!handle) return null;
    const ref: DirectoryRef = { kind: 'directory-handle', name: handle.name, handle };
    this.mountedDirectory = ref;
    return ref;
  }

  public async listDirectory(dir: DirectoryRef): Promise<FileEntry[]> {
    if (dir.kind !== 'directory-handle') {
      throw new Error(
        'WebAdapter cannot list a directory by path: web directories only exist as picked handles.'
      );
    }
    const entries = await localMediaService.listDirectoryEntries(dir.handle);
    return entries.map((entry) => ({
      name: entry.name,
      relativePath: entry.relativePath,
      kind: entry.kind
    }));
  }

  public async readFile(entry: FileEntry): Promise<Uint8Array> {
    const handle = this.resolveMountedHandle();
    if (!handle) {
      throw new Error('No media directory is mounted: pick a directory before reading files.');
    }
    return localMediaService.readDirectoryFile(handle, entry.relativePath);
  }

  public async writeFile(name: string, bytes: Uint8Array): Promise<void> {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      throw new Error('writeFile needs a browser document: no save target exists here.');
    }
    // Copia plana: el Blob debe poseer sus bytes, no ser una vista sobre un buffer mayor.
    const blob = new Blob([bytes.slice().buffer as ArrayBuffer], {
      type: 'application/octet-stream'
    });
    const pickerWindow = window as unknown as SavePickerWindow;
    if (typeof pickerWindow.showSaveFilePicker === 'function') {
      try {
        const fileHandle = await pickerWindow.showSaveFilePicker({ suggestedName: name });
        const writable = await fileHandle.createWritable();
        await writable.write(blob);
        await writable.close();
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        throw err;
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }


  public async mediaUrl(ref: MediaRef): Promise<string> {
    if ('lessonId' in ref) {
      const url = await localMediaService.getPlaybackUrl(ref.lessonId);
      if (!url) {
        throw new Error(`No playable local file is linked to lesson ${ref.lessonId}.`);
      }
      this.lessonUrlByObjectUrl.set(url, ref.lessonId);
      return url;
    }
    const handle = this.resolveMountedHandle();
    if (!handle) {
      throw new Error('No media directory is mounted: pick a directory before resolving a media path.');
    }
    const file = await localMediaService.resolveMountedFile(ref.path);
    if (!file) {
      throw new Error(`No file at "${ref.path}" inside the mounted media directory.`);
    }
    const url = URL.createObjectURL(file);
    this.pathObjectUrls.add(url);
    return url;
  }

  // URL desconocida = no emitida por este adapter: ignorarla antes que revocar una URL
  // ajena que otro dueño puede seguir usando.
  public revokeMediaUrl(url: string): void {
    if (this.pathObjectUrls.has(url)) {
      this.pathObjectUrls.delete(url);
      URL.revokeObjectURL(url);
      return;
    }
    const lessonId = this.lessonUrlByObjectUrl.get(url);
    if (lessonId !== undefined) {
      this.lessonUrlByObjectUrl.delete(url);
      localMediaService.revokePlaybackUrl(lessonId);
      return;
    }
  }

  // También libera las URL que el propio media service emitió (lleva su contabilidad).
  public revokeAllMediaUrls(): void {
    for (const url of this.pathObjectUrls) {
      URL.revokeObjectURL(url);
    }
    this.pathObjectUrls.clear();
    this.lessonUrlByObjectUrl.clear();
    localMediaService.revokeAllObjectUrls();
  }

  public getMountedDirectoryName(): string | null {
    if (this.mountedDirectory) return this.mountedDirectory.name;
    return localMediaService.getDirectoryName();
  }


  public async getHubLanUrl(): Promise<{ url: string; pairingCode: string } | null> {
    return null;
  }

  private resolveMountedHandle(): FileSystemDirectoryHandle | null {
    if (this.mountedDirectory?.kind === 'directory-handle') {
      return this.mountedDirectory.handle;
    }
    return localMediaService.getActiveDirectoryHandle();
  }
}

export const webAdapter = new WebAdapter();
