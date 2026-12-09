/**
 * Web implementation of `PlatformAdapter`.
 *
 * Composition, not a rewrite: the adapter wraps the existing `dbBridge`
 * (which stays the owner of init / CAS / persist / IndexedDB /
 * BroadcastChannel) and `localMediaService` (which stays the owner of
 * the File System Access API state). Every method below delegates to one
 * of them; no storage or media behavior is reimplemented here.
 *
 * What the web cannot do, it says so: `getHubLanUrl()` returns null and
 * `listDirectory()` rejects a path-based ref, instead of faking success.
 */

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

/** Minimal shape of the save-file picker (not in every TS lib.dom). */
interface SavePickerWindow {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
  }) => Promise<FileSystemFileHandle>;
}

export class WebAdapter implements PlatformAdapter {
  readonly kind = 'web' as const;

  /** Directory picked through this adapter (null until the user picks one). */
  private mountedDirectory: DirectoryRef | null = null;
  /** `blob:` URLs this adapter created for `{ path }` media refs. */
  private pathObjectUrls = new Set<string>();
  /** `blob:` URLs returned for `{ lessonId }` refs, keyed back to the lesson for revocation. */
  private lessonUrlByObjectUrl = new Map<string, string>();

  // --- Database ---------------------------------------------------------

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
    // Sets the bridge language too: it forwards to the platform module
    // language (`StaleWriteError` messages) as well.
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

  public onExternalChange(cb: () => void): () => void {
    // Fire on the transition INTO `stale-other-tab`, which is exactly the
    // report the bridge emits when another tab persisted a newer revision.
    // `subscribeStorage` calls the listener immediately with the current
    // report, so the initial state is captured first: an already-stale
    // tab does not fire spuriously on subscribe (the app already shows
    // that state from the report itself).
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

  public async exportPersistedRecovery(): Promise<string | null> {
    return dbBridge.exportPersistedRecovery();
  }

  public getDatabaseForRecovery(): DatabaseHandle | null {
    return dbBridge.getDatabaseForRecovery();
  }

  // --- Files --------------------------------------------------------------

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
    // A plain copy: Blob must own its bytes, not a view over a larger buffer.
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
        // The user cancelling the dialog is not a failure.
        if (err instanceof DOMException && err.name === 'AbortError') return;
        throw err;
      }
    }
    // Fallback where there is no save picker: plain download, as the
    // backup export does today.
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
    // Unknown URL: not issued by this adapter. Ignore it rather than
    // revoking an object URL another owner may still be using.
  }

  public revokeAllMediaUrls(): void {
    for (const url of this.pathObjectUrls) {
      URL.revokeObjectURL(url);
    }
    this.pathObjectUrls.clear();
    this.lessonUrlByObjectUrl.clear();
    // Also releases the lesson / individual-file URLs the media service
    // itself issued (its own bookkeeping, e.g. `associateIndividualFile`).
    localMediaService.revokeAllObjectUrls();
  }

  public getMountedDirectoryName(): string | null {
    if (this.mountedDirectory) return this.mountedDirectory.name;
    return localMediaService.getDirectoryName();
  }

  // --- Desktop hub only -----------------------------------------------------

  public async getHubLanUrl(): Promise<{ url: string; pairingCode: string } | null> {
    return null;
  }

  /**
   * The directory `readFile` / `mediaUrl({ path })` resolve against: the
   * one picked through this adapter when there is one, otherwise the one
   * the folder-scan flow mounted (so a folder mounted before routing
   * keeps working).
   */
  private resolveMountedHandle(): FileSystemDirectoryHandle | null {
    if (this.mountedDirectory?.kind === 'directory-handle') {
      return this.mountedDirectory.handle;
    }
    return localMediaService.getActiveDirectoryHandle();
  }
}

/** The adapter the app uses on the web. */
export const webAdapter = new WebAdapter();
