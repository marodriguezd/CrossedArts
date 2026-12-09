/** Local media via the File System Access API. Temporary URLs and handles are NEVER persisted to SQLite (AGENTS.md invariant 5). */

import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';
import { resolveAppLanguage } from '../i18n/resolveAppLanguage.ts';

export interface DiscoveredMediaFile {
  name: string;
  relativePath: string;
  fileHandle: FileSystemFileHandle;
}

export interface MediaScanReport {
  directoryName: string;
  totalDiscovered: number;
  matchedCount: number;
  unmatchedCount: number;
  ambiguousMatches: string[];
}

export interface LocalDirectoryEntry {
  name: string;
  relativePath: string;
  kind: 'file' | 'directory';
}

export interface MatchCandidate {
  id: string;
  title: string;
  media_url?: string;
}

export const SUPPORTED_MEDIA_EXTENSIONS = new Set([
  '.mp4',
  '.webm',
  '.ogg',
  '.mov',
  '.m4v',
  '.mp3',
  '.wav',
  '.m4a'
]);

/** Normalizes file names by dropping extensions, special characters and separators: "01. Introducción al Virtual DOM" -> "01 introduccion al virtual dom". */
export function normalizeMediaStem(name: string): string {
  if (!name) return '';
  let baseName = name;
  const lastDotIndex = name.lastIndexOf('.');
  if (lastDotIndex > 0) {
    const ext = name.slice(lastDotIndex).toLowerCase();
    if (SUPPORTED_MEDIA_EXTENSIONS.has(ext)) {
      baseName = name.slice(0, lastDotIndex);
    }
  }

  return baseName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // Strip tildes/accents
    .toLowerCase()
    .replace(/[-_.]+/g, ' ')
    .replace(/[^\w\s]/g, '')
    .trim()
    .replace(/\s+/g, ' ');
}

export function isSupportedMedia(fileName: string): boolean {
  const dotIndex = fileName.lastIndexOf('.');
  if (dotIndex === -1) return false;
  const ext = fileName.slice(dotIndex).toLowerCase();
  return SUPPORTED_MEDIA_EXTENSIONS.has(ext);
}

export type MatchTier = 'EXACT_PATH' | 'EXACT_NAME' | 'STEM_MATCH' | 'TITLE_FALLBACK';

/**
 * Deterministic file<->lesson matching by strength tiers: 1. EXACT_PATH
 * (normalized relative path), 2. EXACT_NAME, 3. STEM_MATCH (from file name),
 * 4. TITLE_FALLBACK (from lesson title, weakest). A higher tier always
 * prevails; multiple candidates within the strongest tier declare AMBIGUITY
 * and no assignment happens (never guess).
 */
export function matchFilesToLessons(
  files: DiscoveredMediaFile[],
  lessons: MatchCandidate[]
): {
  matchedMap: Map<string, DiscoveredMediaFile>;
  matchedCount: number;
  unmatchedFiles: DiscoveredMediaFile[];
  ambiguousLessons: string[];
} {
  const matchedMap = new Map<string, DiscoveredMediaFile>();
  const ambiguousLessons: string[] = [];
  const assignedFilePaths = new Set<string>();

  const filesByRelativePath = new Map<string, DiscoveredMediaFile>();
  const filesByExactName = new Map<string, DiscoveredMediaFile[]>();
  const filesByStem = new Map<string, DiscoveredMediaFile[]>();

  for (const file of files) {
    const relLower = file.relativePath.toLowerCase().replace(/\\/g, '/');
    const exactLower = file.name.toLowerCase();
    const normStem = normalizeMediaStem(file.name);

    filesByRelativePath.set(relLower, file);

    if (!filesByExactName.has(exactLower)) filesByExactName.set(exactLower, []);
    filesByExactName.get(exactLower)!.push(file);

    if (normStem) {
      if (!filesByStem.has(normStem)) filesByStem.set(normStem, []);
      filesByStem.get(normStem)!.push(file);
    }
  }

  for (const lesson of lessons) {
    let bestCandidates: DiscoveredMediaFile[] = [];
    let bestTier: MatchTier | null = null;

    if (lesson.media_url) {
      const cleanUrl = lesson.media_url.trim().toLowerCase().replace(/\\/g, '/');
      const filenameFromUrl = cleanUrl.split('/').pop() || cleanUrl;
      const urlStem = normalizeMediaStem(filenameFromUrl);

      if (filesByRelativePath.has(cleanUrl)) {
        bestCandidates = [filesByRelativePath.get(cleanUrl)!];
        bestTier = 'EXACT_PATH';
      }

      if (!bestTier && filesByExactName.has(filenameFromUrl)) {
        bestCandidates = filesByExactName.get(filenameFromUrl)!;
        bestTier = 'EXACT_NAME';
      }

      if (!bestTier && urlStem && filesByStem.has(urlStem)) {
        bestCandidates = filesByStem.get(urlStem)!;
        bestTier = 'STEM_MATCH';
      }
    }

    if (!bestTier && lesson.title) {
      const titleStem = normalizeMediaStem(lesson.title);
      // Avoid false positives when the resulting stem is too short (<3 chars)
      if (titleStem && titleStem.length >= 3 && filesByStem.has(titleStem)) {
        bestCandidates = filesByStem.get(titleStem)!;
        bestTier = 'TITLE_FALLBACK';
      }
    }

    if (bestCandidates.length === 1) {
      const matched = bestCandidates[0];
      matchedMap.set(lesson.id, matched);
      assignedFilePaths.add(matched.relativePath);
    } else if (bestCandidates.length > 1) {
      ambiguousLessons.push(lesson.title || lesson.id);
    }
  }

  const unmatchedFiles = files.filter(f => !assignedFilePaths.has(f.relativePath));

  return {
    matchedMap,
    matchedCount: matchedMap.size,
    unmatchedFiles,
    ambiguousLessons
  };
}

class LocalMediaService {
  private activeDirectoryHandle: FileSystemDirectoryHandle | null = null;
  private discoveredFiles: DiscoveredMediaFile[] = [];
  private lessonFileMap = new Map<string, DiscoveredMediaFile>();
  private individualFileMap = new Map<string, File>(); // lessonId -> File (individual association)
  private activeObjectUrls = new Map<string, string>(); // lessonId -> objectUrl
  private lastReport: MediaScanReport | null = null;

  public isSupported(): boolean {
    return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
  }

  public getDirectoryName(): string | null {
    return this.activeDirectoryHandle ? this.activeDirectoryHandle.name : null;
  }

  public getLastReport(): MediaScanReport | null {
    return this.lastReport;
  }

  public hasActiveFolder(): boolean {
    return this.activeDirectoryHandle !== null;
  }

  public getDiscoveredFilesCount(): number {
    return this.discoveredFiles.length;
  }

  public getActiveDirectoryHandle(): FileSystemDirectoryHandle | null {
    return this.activeDirectoryHandle;
  }

/** Mounting a new folder discards the previous scan: discovered files, lesson matches and live object URLs belong to the old folder. Returns null when the user cancels; throws when the platform cannot pick a directory at all. */
  public async pickDirectoryHandle(): Promise<FileSystemDirectoryHandle | null> {
    if (!this.isSupported()) {
      throw new Error(translateKey(resolveAppLanguage(), 'media.fsUnsupported'));
    }
    let dirHandle: FileSystemDirectoryHandle;
    try {
      // @ts-ignore
      dirHandle = await window.showDirectoryPicker();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return null;
      throw err;
    }
    this.activeDirectoryHandle = dirHandle;
    this.revokeAllObjectUrls();
    this.discoveredFiles = [];
    this.lessonFileMap = new Map();
    this.lastReport = null;
    return dirHandle;
  }

  public async listDirectoryEntries(
    dirHandle: FileSystemDirectoryHandle
  ): Promise<LocalDirectoryEntry[]> {
    const entries: LocalDirectoryEntry[] = [];
    await this.collectDirectoryEntries(dirHandle, '', entries);
    return entries;
  }

  private async collectDirectoryEntries(
    dirHandle: FileSystemDirectoryHandle,
    currentPath: string,
    out: LocalDirectoryEntry[]
  ): Promise<void> {
    // @ts-ignore
    for await (const entry of dirHandle.values()) {
      const entryPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
      if (entry.kind === 'file') {
        out.push({ name: entry.name, relativePath: entryPath, kind: 'file' });
      } else if (entry.kind === 'directory') {
        out.push({ name: entry.name, relativePath: entryPath, kind: 'directory' });
        if (!entry.name.startsWith('.')) {
          await this.collectDirectoryEntries(entry as FileSystemDirectoryHandle, entryPath, out);
        }
      }
    }
  }

/** Throws a clear error when the path escapes the directory (`..`), does not exist, or is not a file; never returns invented bytes. */
  public async readDirectoryFile(
    dirHandle: FileSystemDirectoryHandle,
    relativePath: string
  ): Promise<Uint8Array> {
    const file = await this.resolveDirectoryFile(dirHandle, relativePath);
    if (!file) {
      throw new Error(`Missing file "${relativePath}" inside the mounted directory.`);
    }
    const buffer = await file.arrayBuffer();
    return new Uint8Array(buffer);
  }

  public async resolveMountedFile(relativePath: string): Promise<File | null> {
    if (!this.activeDirectoryHandle) return null;
    return this.resolveDirectoryFile(this.activeDirectoryHandle, relativePath);
  }

  private async resolveDirectoryFile(
    dirHandle: FileSystemDirectoryHandle,
    relativePath: string
  ): Promise<File | null> {
    const segments = relativePath.split('/').filter((s) => s.length > 0 && s !== '.');
    if (segments.length === 0 || segments.some((s) => s === '..')) return null;
    let current: FileSystemDirectoryHandle = dirHandle;
    for (let i = 0; i < segments.length - 1; i++) {
      try {
        current = await current.getDirectoryHandle(segments[i]);
      } catch {
        return null;
      }
    }
    try {
      const fileHandle = await current.getFileHandle(segments[segments.length - 1]);
      return await fileHandle.getFile();
    } catch {
      return null;
    }
  }

  public associateIndividualFile(
    lessonId: string,
    file: File,
    lang: LanguageCode = resolveAppLanguage()
  ): { success: boolean; error?: string } {
    if (!isSupportedMedia(file.name)) {
      const ext = file.name.slice(file.name.lastIndexOf('.'));
      return {
        success: false,
        // The message follows the UI language through the shared dictionary;
        // tests PIN the language instead of depending on the environment.
        error: translateKey(lang, 'media.unsupportedFormat', {
          ext: ext || translateKey(lang, 'media.noExtension'),
          formats: Array.from(SUPPORTED_MEDIA_EXTENSIONS).join(', '),
        })
      };
    }

    this.revokePlaybackUrl(lessonId);

    this.individualFileMap.set(lessonId, file);
    return { success: true };
  }

  public hasIndividualFile(lessonId: string): boolean {
    return this.individualFileMap.has(lessonId);
  }

  public clearIndividualFile(lessonId: string): void {
    this.revokePlaybackUrl(lessonId);
    this.individualFileMap.delete(lessonId);
  }

  public async pickAndScanDirectory(lessons: MatchCandidate[]): Promise<MediaScanReport> {
    if (!this.isSupported()) {
      throw new Error(translateKey(resolveAppLanguage(), 'media.fsUnsupported'));
    }

    // @ts-ignore
    const dirHandle: FileSystemDirectoryHandle = await window.showDirectoryPicker();
    this.activeDirectoryHandle = dirHandle;

    this.revokeAllObjectUrls();

    this.discoveredFiles = [];
    await this.scanDirectoryRecursive(dirHandle, '');

    const { matchedMap, matchedCount, unmatchedFiles, ambiguousLessons } = matchFilesToLessons(
      this.discoveredFiles,
      lessons
    );

    this.lessonFileMap = matchedMap;

    const report: MediaScanReport = {
      directoryName: dirHandle.name,
      totalDiscovered: this.discoveredFiles.length,
      matchedCount,
      unmatchedCount: unmatchedFiles.length,
      ambiguousMatches: ambiguousLessons
    };

    this.lastReport = report;
    return report;
  }

  public hasLinkedFile(lessonId: string): boolean {
    return this.lessonFileMap.has(lessonId) || this.individualFileMap.has(lessonId);
  }

/** Re-match after a restore: lesson ids may have changed but the files on disk are the same. Returns null when no folder is mounted — a missing folder is not an error; the caller guides the user to link one. */
  public relinkLessons(lessons: MatchCandidate[]): {
    report: MediaScanReport;
    unlinkedLessons: MatchCandidate[];
  } | null {
    const report = this.remapLessons(lessons);
    if (!report) return null;
    return {
      report,
      unlinkedLessons: lessons.filter(l => !this.hasLinkedFile(l.id))
    };
  }

  public remapLessons(lessons: MatchCandidate[]): MediaScanReport | null {
    if (!this.activeDirectoryHandle || this.discoveredFiles.length === 0) return null;

    const { matchedMap, matchedCount, unmatchedFiles, ambiguousLessons } = matchFilesToLessons(
      this.discoveredFiles,
      lessons
    );

    this.lessonFileMap = matchedMap;
    const report: MediaScanReport = {
      directoryName: this.activeDirectoryHandle.name,
      totalDiscovered: this.discoveredFiles.length,
      matchedCount,
      unmatchedCount: unmatchedFiles.length,
      ambiguousMatches: ambiguousLessons
    };
    this.lastReport = report;
    return report;
  }

/** Cached `blob:` URL, created on first use. Callers must release it on lesson change or view exit (AGENTS.md invariant 5). */
  public async getPlaybackUrl(lessonId: string): Promise<string | null> {
    if (this.activeObjectUrls.has(lessonId)) {
      return this.activeObjectUrls.get(lessonId)!;
    }

    if (this.individualFileMap.has(lessonId)) {
      const file = this.individualFileMap.get(lessonId)!;
      try {
        const objectUrl = URL.createObjectURL(file);
        this.activeObjectUrls.set(lessonId, objectUrl);
        return objectUrl;
      } catch (err) {
        console.warn(`Error al crear object URL para archivo individual en lección ${lessonId}:`, err);
        return null;
      }
    }

    const fileEntry = this.lessonFileMap.get(lessonId);
    if (!fileEntry) return null;

    try {
      const file: File = await fileEntry.fileHandle.getFile();
      const objectUrl = URL.createObjectURL(file);
      this.activeObjectUrls.set(lessonId, objectUrl);
      return objectUrl;
    } catch (err) {
      console.warn(`Error al leer archivo local para la lección ${lessonId}:`, err);
      return null;
    }
  }

  public revokePlaybackUrl(lessonId: string): void {
    const url = this.activeObjectUrls.get(lessonId);
    if (url) {
      try {
        URL.revokeObjectURL(url);
      } catch (err) {
        console.warn('Error revocando object URL:', err);
      }
      this.activeObjectUrls.delete(lessonId);
    }
  }

  public revokeAllObjectUrls(): void {
    for (const [lessonId, url] of this.activeObjectUrls.entries()) {
      try {
        URL.revokeObjectURL(url);
      } catch (err) {
        console.warn(`Error revocando object URL para lección ${lessonId}:`, err);
      }
    }
    this.activeObjectUrls.clear();
  }

  private async scanDirectoryRecursive(
    dirHandle: FileSystemDirectoryHandle,
    currentPath: string
  ): Promise<void> {
    // @ts-ignore
    for await (const entry of dirHandle.values()) {
      const entryPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
      if (entry.kind === 'file') {
        if (isSupportedMedia(entry.name)) {
          this.discoveredFiles.push({
            name: entry.name,
            relativePath: entryPath,
            fileHandle: entry as FileSystemFileHandle
          });
        }
      } else if (entry.kind === 'directory') {
        if (!entry.name.startsWith('.')) {
          await this.scanDirectoryRecursive(entry as FileSystemDirectoryHandle, entryPath);
        }
      }
    }
  }
}

export const localMediaService = new LocalMediaService();
