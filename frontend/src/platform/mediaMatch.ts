/**
 * Tiered lesson-to-file matching over native `FileEntry` names, shared
 * by the native adapters (Tauri and Capacitor).
 *
 * Same rules and tiebreaks as `matchFilesToLessons` in
 * `localMediaService` (which is typed over browser file handles):
 * exact relative path, exact file name, normalized stem from
 * `media_url`, normalized stem from the lesson title. Several
 * candidates in the best tier mean ambiguity, and ambiguity never
 * guesses: it returns null.
 */

import { normalizeMediaStem } from '../services/localMediaService.ts';
import type { FileEntry } from './platformAdapter.ts';

/** Matches one lesson against the media files of a mounted directory. */
export function matchMediaFile(
  files: FileEntry[],
  lesson: { mediaUrl: string | null; title: string }
): FileEntry | null {
  const byRelativePath = new Map<string, FileEntry>();
  const byExactName = new Map<string, FileEntry[]>();
  const byStem = new Map<string, FileEntry[]>();
  for (const file of files) {
    byRelativePath.set(file.relativePath.toLowerCase().replace(/\\/g, '/'), file);
    const exact = file.name.toLowerCase();
    const exactList = byExactName.get(exact) ?? [];
    exactList.push(file);
    byExactName.set(exact, exactList);
    const stem = normalizeMediaStem(file.name);
    if (stem) {
      const stemList = byStem.get(stem) ?? [];
      stemList.push(file);
      byStem.set(stem, stemList);
    }
  }

  let best: FileEntry[] = [];
  if (lesson.mediaUrl) {
    const cleanUrl = lesson.mediaUrl.trim().toLowerCase().replace(/\\/g, '/');
    const filenameFromUrl = cleanUrl.split('/').pop() || cleanUrl;
    const urlStem = normalizeMediaStem(filenameFromUrl);
    if (byRelativePath.has(cleanUrl)) {
      best = [byRelativePath.get(cleanUrl)!];
    } else if (byExactName.has(filenameFromUrl)) {
      best = byExactName.get(filenameFromUrl)!;
    } else if (urlStem && byStem.has(urlStem)) {
      best = byStem.get(urlStem)!;
    }
  }
  if (best.length === 0 && lesson.title) {
    const titleStem = normalizeMediaStem(lesson.title);
    if (titleStem && titleStem.length >= 3 && byStem.has(titleStem)) {
      best = byStem.get(titleStem)!;
    }
  }
  return best.length === 1 ? best[0] : null;
}
