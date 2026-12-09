/**
 * In-memory service for discovering, matching, and playing local media through
 * the browser File System Access API. Temporary URLs and handles are never
 * persisted to SQLite (AGENTS.md invariant 5).
 */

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

/** One entry of a mounted directory, listed by the adapter primitives. */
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

/**
 * Normalizes file names by dropping extensions, special characters, and
 * separators.
 * For example: "01. Introducción al Virtual DOM y Fiber" -> "01 introduccion al virtual dom y fiber"
 * "01-virtual-dom-fiber.mp4" -> "01 virtual dom fiber"
 */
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
 * Deterministic matching between discovered files and lessons by strength tiers.
 * Hierarchical tiers:
 * 1. EXACT_PATH: exact match on the normalized relative path (strongest).
 * 2. EXACT_NAME: exact match on the file name including extension.
 * 3. STEM_MATCH: match on the normalized stem derived from the file name.
 * 4. TITLE_FALLBACK: match on the normalized stem derived from the lesson title (weakest).
 *
 * Tiebreak and ambiguity rules:
 * - A higher tier always prevails over lower tiers.
 * - Multiple candidates within the same strongest tier declare ambiguity and
 *   no assignment happens.
 * - No false positives are admitted when normalization yields empty or
 *   unrelated names.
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

  // Indexes for deterministic lookup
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

      // Tier 1: EXACT_PATH
      if (filesByRelativePath.has(cleanUrl)) {
        bestCandidates = [filesByRelativePath.get(cleanUrl)!];
        bestTier = 'EXACT_PATH';
      }

      // Tier 2: EXACT_NAME (when no exact path match occurred)
      if (!bestTier && filesByExactName.has(filenameFromUrl)) {
        bestCandidates = filesByExactName.get(filenameFromUrl)!;
        bestTier = 'EXACT_NAME';
      }

      // Tier 3: STEM_MATCH from media_url
      if (!bestTier && urlStem && filesByStem.has(urlStem)) {
        bestCandidates = filesByStem.get(urlStem)!;
        bestTier = 'STEM_MATCH';
      }
    }

    // Tier 4: TITLE_FALLBACK (only without a prior candidate and when the title has a meaningful stem)
    if (!bestTier && lesson.title) {
      const titleStem = normalizeMediaStem(lesson.title);
      // Avoid false positives when the resulting stem is too short (<3 chars)
      if (titleStem && titleStem.length >= 3 && filesByStem.has(titleStem)) {
        bestCandidates = filesByStem.get(titleStem)!;
        bestTier = 'TITLE_FALLBACK';
      }
    }

    // Final evaluation of the best-candidate set
    if (bestCandidates.length === 1) {
      const matched = bestCandidates[0];
      matchedMap.set(lesson.id, matched);
      assignedFilePaths.add(matched.relativePath);
    } else if (bestCandidates.length > 1) {
      // Ambiguity within one tier: never guess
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

  /**
   * Adapter primitive: the directory mounted by any flow (folder scan or
   * adapter pick), or null when none is mounted.
   */
  public getActiveDirectoryHandle(): FileSystemDirectoryHandle | null {
    return this.activeDirectoryHandle;
  }

  /**
   * Adapter primitive: opens the native directory picker and mounts the
   * chosen folder, without scanning or matching anything (that stays in
   * `pickAndScanDirectory`). Returns null when the user cancels the
   * dialog; throws when the platform cannot pick a directory at all.
   * Mounting a new folder discards the previous scan: discovered files,
   * lesson matches and live object URLs belong to the old folder.
   */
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

  /**
   * Adapter primitive: lists every entry of a directory, recursively.
   * Hidden directories (dot-prefixed) are skipped, as in the media scan.
   * Files are not filtered by extension: the caller decides what it needs.
   */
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

  /**
   * Adapter primitive: reads one file inside a directory by relative
   * path (`a/b/c.mp4`). Throws a clear error when the path escapes the
   * directory (`..`), does not exist, or is not a file; never returns
   * invented bytes.
   */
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

  /**
   * Adapter primitive: resolves a relative path inside the currently
   * mounted folder to its `File`, or null when no folder is mounted or
   * the path does not resolve to a file.
   */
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

  /**
   * Associates a user-selected individual file with one specific lesson. It
   * validates the extension, persists nothing to SQLite, and updates the
   * in-memory playback map.
   */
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

    // Revoke the lesson's previous URL when present
    this.revokePlaybackUrl(lessonId);

    // Store the reference in memory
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

  /**
   * Opens the native directory picker, recursively scans media files, and
   * matches them against the provided lessons.
   */
  public async pickAndScanDirectory(lessons: MatchCandidate[]): Promise<MediaScanReport> {
    if (!this.isSupported()) {
      throw new Error(translateKey(resolveAppLanguage(), 'media.fsUnsupported'));
    }

    // @ts-ignore
    const dirHandle: FileSystemDirectoryHandle = await window.showDirectoryPicker();
    this.activeDirectoryHandle = dirHandle;

    // Release object URLs still active from previous sessions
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

  /**
   * Returns true when the lesson already has a playable local file, either
   * matched by folder scan or associated individually for this session.
   */
  public hasLinkedFile(lessonId: string): boolean {
    return this.lessonFileMap.has(lessonId) || this.individualFileMap.has(lessonId);
  }

  /**
   * Re-matches already discovered in-memory files against a new lesson list
   * (e.g. after restoring a backup, when lesson ids may have changed but the
   * files on disk are the same). Returns the scan report plus the lessons
   * left without a file, or null when there is no mounted folder to rematch
   * against. A missing folder is not an error: the caller decides how to
   * guide the user to link one.
   */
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

  /**
   * Re-matches already discovered in-memory files against a new lesson list.
   */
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

  /**
   * Returns a cached `blob:` URL, creating one on first use. Callers must
   * release it on lesson change or view exit (AGENTS.md invariant 5).
   */
  public async getPlaybackUrl(lessonId: string): Promise<string | null> {
    if (this.activeObjectUrls.has(lessonId)) {
      return this.activeObjectUrls.get(lessonId)!;
    }

    // 1. Priority: file associated individually for this session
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

    // 2. File matched by folder scan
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

  /**
   * Revokes one specific object URL when the user switches lessons or unmounts.
   */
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

  /**
   * Revokes every active ephemeral object URL.
   */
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

  /**
   * Asynchronous recursive folder scan.
   */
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
        // Skip hidden directories and OS metadata
        if (!entry.name.startsWith('.')) {
          await this.scanDirectoryRecursive(entry as FileSystemDirectoryHandle, entryPath);
        }
      }
    }
  }
}

export const localMediaService = new LocalMediaService();
