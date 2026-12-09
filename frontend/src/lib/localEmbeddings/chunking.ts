import { sha256BytesHex } from '../sha256.ts';

export type SemanticSourceType = 'course' | 'lesson' | 'book' | 'note' | 'flashcard' | 'concept' | 'practice';

export interface SemanticChunk {
  chunkId: string;
  sourceType: SemanticSourceType;
  sourceId: string;
  title: string;
  text: string;
  contentHash: string;
  page?: number;
  chapter?: string;
  /**
   * The chunk carries real BODY content, not just a header/metadata line. The provenance gate uses this: metadata alone can never satisfy «there is substantive context».
   */
  substantive?: boolean;
  /** Owning resource (course or book), so scoped retrieval keeps the artifact. */
  resourceId?: string;
  /** Owning lesson, so lesson-scoped retrieval keeps notes/cards/practice. */
  lessonId?: string;
}

export interface LessonChunkInput {
  id: string;
  title: string;
  content?: string | null;
  duration_minutes?: number;
}

export interface ModuleChunkInput {
  id: string;
  title: string;
  lessons?: LessonChunkInput[];
}

export interface CourseChunkInput {
  id: string;
  title: string;
  category?: string;
  description?: string | null;
  modules?: ModuleChunkInput[];
}

export interface BookChunkInput {
  id: string;
  title: string;
  author?: string | null;
  category?: string;
  description?: string | null;
  reading_percentage?: number;
}

export interface NoteChunkInput {
  id: string;
  title: string;
  content?: string | null;
  tags?: string | null;
  resource_id?: string | null;
  lesson_id?: string | null;
}

export interface FlashcardChunkInput {
  id: string;
  front: string;
  back: string;
  resource_id?: string | null;
  lesson_id?: string | null;
}

export interface ConceptChunkInput {
  id: string;
  name: string;
  description?: string | null;
}

/**
 * Practice work: learner-PRODUCED evidence, a first-class knowledge source (not a resource appendix), indexed with its meaningful fields with provenance intact.
 */
export interface PracticeChunkInput {
  id: string;
  title: string;
  description?: string | null;
  content?: string | null;
  notes?: string | null;
  kind?: string | null;
  resource_id?: string | null;
  lesson_id?: string | null;
}

export interface ChunkableResources {
  courses: CourseChunkInput[];
  books: BookChunkInput[];
  notes: NoteChunkInput[];
  flashcards: FlashcardChunkInput[];
  concepts: ConceptChunkInput[];
  practiceWork?: PracticeChunkInput[];
}

/**
 * Pure SHA-256 (FIPS 180-4) over UTF-8: yields exactly the WebCrypto digest, so both paths are interchangeable.
 */
export function sha256Hex(input: string): string {
  return sha256BytesHex(new TextEncoder().encode(input));
}

/**
 * SHA-256 content hash (64 hex chars): WebCrypto when available, the identical pure fallback otherwise.
 */
export async function computeSha256ContentHash(input: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    try {
      const hashBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    } catch {
    }
  }
  return sha256Hex(input);
}

/**
 * Fast FNV-1a 32-bit hash for UI ids or light compat. NOT cryptographic, and never presented as SHA-256.
 */
export function computeContentHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

const CHUNK_CHAR_LIMIT = 600;
const CHUNK_OVERLAP_CHARS = 80;
const MIN_TAIL_CHARS = 60;

/**
 * Absolute end index of the chunk starting at `cursor`. Boundaries are measured RELATIVE to the chunk's start: the search window starts AT the cursor, so every candidate boundary is compared as an offset inside that window.
 */
function splitAtBoundary(text: string, cursor: number, limit: number): number {
  const maxEnd = cursor + limit;
  if (text.length <= maxEnd) return text.length;
  const window = text.slice(cursor, maxEnd + 1);
  const paragraph = window.lastIndexOf('\n');
  if (paragraph >= Math.floor(limit * 0.5)) return cursor + paragraph + 1;
  const sentence = Math.max(window.lastIndexOf('. '), window.lastIndexOf('.\n'), window.lastIndexOf('? '), window.lastIndexOf('! '));
  if (sentence >= Math.floor(limit * 0.5)) return cursor + sentence + 1;
  const space = window.lastIndexOf(' ');
  if (space >= Math.floor(limit * 0.4)) return cursor + space + 1;
  return maxEnd; // Hard cut: no usable spaces.
}

/**
 * Splits `text` into bounded deterministic chunks with controlled overlap. Empty or short text yields exactly one chunk (no cache bloat).
 */
export function splitIntoBoundedParts(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= CHUNK_CHAR_LIMIT) return [trimmed];

  const parts: string[] = [];
  let cursor = 0;
  while (cursor < trimmed.length) {
    const end = splitAtBoundary(trimmed, cursor, CHUNK_CHAR_LIMIT);
    const part = trimmed.slice(cursor, end).trim();
    if (part) parts.push(part);
    if (end >= trimmed.length) break;
    cursor = Math.max(end - CHUNK_OVERLAP_CHARS, cursor + 1);
  }

  if (parts.length > 1 && parts[parts.length - 1].length < MIN_TAIL_CHARS) {
    const tail = parts.pop()!;
    parts[parts.length - 1] = `${parts[parts.length - 1]} ${tail}`.trim();
  }

  return parts;
}

interface BuildChunkArgs {
  baseId: string;
  sourceType: SemanticChunk['sourceType'];
  sourceId: string;
  title: string;
  headerText: string;
  bodyText: string;
  page?: number;
  chapter?: string;
  resourceId?: string;
  lessonId?: string;
}

function buildChunksForSource(args: BuildChunkArgs): SemanticChunk[] {
  const { baseId, sourceType, sourceId, title, headerText, bodyText, page, chapter, resourceId, lessonId } = args;
  const bodyParts = splitIntoBoundedParts(bodyText);
  if (bodyParts.length === 0) {
    const text = headerText.trim();
    if (!text) return [];
    return [{
      chunkId: baseId,
      sourceType,
      sourceId,
      title,
      text,
      contentHash: computeContentHash(text),
      page,
      chapter,
      // Metadata only: it must never satisfy the provenance gate.
      substantive: false,
      resourceId,
      lessonId
    }];
  }

  return bodyParts.map((bodyPart, index) => {
    const text = index === 0
      ? `${headerText} ${bodyPart}`.trim()
      : `${headerText} (parte ${index + 1}) ${bodyPart}`.trim();
    return {
      chunkId: index === 0 ? baseId : `${baseId}_p${index + 1}`,
      sourceType,
      sourceId,
      title: index === 0 ? title : `${title} (parte ${index + 1})`,
      text,
      contentHash: computeContentHash(text),
      page,
      chapter,
      substantive: true,
      resourceId,
      lessonId
    };
  });
}

function notePageFromTags(tags?: string | null): number | undefined {
  if (!tags) return undefined;
  const pageMatch = tags.match(/pág:(\d+)/i);
  return pageMatch ? parseInt(pageMatch[1], 10) : undefined;
}

/**
 * Splits and normalizes CrossedArts learning resources into bounded semantic chunks.
 * Long content (lessons, notes) yields several chunks instead of truncation.
 */
export function createSemanticChunksFromResources(resources: ChunkableResources): SemanticChunk[] {
  const chunks: SemanticChunk[] = [];

  for (const c of resources.courses || []) {
    const courseHeader = `Curso: ${c.title}. Categoría: ${c.category || 'General'}.`;
    chunks.push(...buildChunksForSource({
      baseId: `course_${c.id}`,
      sourceType: 'course',
      sourceId: c.id,
      title: c.title,
      headerText: courseHeader,
      bodyText: c.description || '',
      resourceId: c.id
    }));

    for (const m of c.modules || []) {
      for (const l of m.lessons || []) {
        const lessonHeader = `Lección: ${l.title} en módulo ${m.title} del curso ${c.title}. Duración: ${l.duration_minutes || 0}m.`;
        chunks.push(...buildChunksForSource({
          baseId: `lesson_${l.id}`,
          sourceType: 'lesson',
          sourceId: l.id,
          title: `${c.title} › ${l.title}`,
          headerText: lessonHeader,
          bodyText: (l.content || '').trim(),
          resourceId: c.id,
          lessonId: l.id
        }));
      }
    }
  }

  for (const b of resources.books || []) {
    const bookHeader = `Libro: ${b.title}. Autor: ${b.author || 'Desconocido'}. Categoría: ${b.category || 'General'}. Progreso: ${b.reading_percentage ?? 0}%.`;
    chunks.push(...buildChunksForSource({
      baseId: `book_${b.id}`,
      sourceType: 'book',
      sourceId: b.id,
      title: b.title,
      headerText: bookHeader,
      bodyText: b.description || '',
      resourceId: b.id
    }));
  }

  for (const n of resources.notes || []) {
    const noteHeader = `Nota: ${n.title}.`;
    chunks.push(...buildChunksForSource({
      baseId: `note_${n.id}`,
      sourceType: 'note',
      sourceId: n.id,
      title: n.title,
      headerText: noteHeader,
      bodyText: (n.content || '').trim(),
      page: notePageFromTags(n.tags),
      resourceId: n.resource_id || undefined,
      lessonId: n.lesson_id || undefined
    }));
  }

  for (const f of resources.flashcards || []) {
    chunks.push(...buildChunksForSource({
      baseId: `flashcard_${f.id}`,
      sourceType: 'flashcard',
      sourceId: f.id,
      title: `Flashcard: ${f.front}`,
      headerText: 'Tarjeta mnemotécnica.',
      bodyText: `Pregunta: ${f.front}. Respuesta: ${f.back}`.trim(),
      resourceId: f.resource_id || undefined,
      lessonId: f.lesson_id || undefined
    }));
  }

  for (const con of resources.concepts || []) {
    chunks.push(...buildChunksForSource({
      baseId: `concept_${con.id}`,
      sourceType: 'concept',
      sourceId: con.id,
      title: con.name,
      headerText: `Concepto: ${con.name}.`,
      bodyText: con.description || ''
    }));
  }

  for (const pw of resources.practiceWork || []) {
    const practiceHeader = `Trabajo práctico: ${pw.title}. Tipo: ${pw.kind || 'exercise'}.`;
    // Fields merge into one canonical text: a change in any of them alters the hash and invalidates only this artifact's chunks.
    const bodyText = [pw.description, pw.content, pw.notes]
      .map((value) => (value || '').trim())
      .filter(Boolean)
      .join('\n\n');
    chunks.push(...buildChunksForSource({
      baseId: `practice_${pw.id}`,
      sourceType: 'practice',
      sourceId: pw.id,
      title: pw.title,
      headerText: practiceHeader,
      bodyText,
      resourceId: pw.resource_id || undefined,
      lessonId: pw.lesson_id || undefined
    }));
  }

  return chunks;
}

/**
 * Splits and normalizes one canonical KnowledgeDocument into bounded semantic chunks.
 */
export function createSemanticChunksFromKnowledgeDocument(doc: {
  id: string;
  sourceType: SemanticChunk['sourceType'];
  sourceId: string;
  title: string;
  headerText: string;
  bodyText: string;
  page?: number;
  chapter?: string;
  resourceId?: string;
  lessonId?: string;
}): SemanticChunk[] {
  return buildChunksForSource({
    baseId: doc.id,
    sourceType: doc.sourceType,
    sourceId: doc.sourceId,
    title: doc.title,
    headerText: doc.headerText,
    bodyText: doc.bodyText,
    page: doc.page,
    chapter: doc.chapter,
    // Anchors travel with the chunk: scoped retrieval filters on them.
    resourceId: doc.resourceId,
    lessonId: doc.lessonId
  });
}

export function createSemanticChunksFromKnowledgeDocuments(
  docs: Array<{
    id: string;
    sourceType: SemanticChunk['sourceType'];
    sourceId: string;
    title: string;
    headerText: string;
    bodyText: string;
    page?: number;
    chapter?: string;
    resourceId?: string;
    lessonId?: string;
  }>
): SemanticChunk[] {
  return docs.flatMap(createSemanticChunksFromKnowledgeDocument);
}

/**
 * Async variant: recomputes each chunk hash with real SHA-256. Vector-cache content identity depends on this property.
 */
export async function createSemanticChunksFromResourcesAsync(
  resources: ChunkableResources
): Promise<SemanticChunk[]> {
  const syncChunks = createSemanticChunksFromResources(resources);
  return Promise.all(
    syncChunks.map(async (c) => ({
      ...c,
      contentHash: await computeSha256ContentHash(c.text)
    }))
  );
}

/**
 * Minimal `KnowledgeDocument` shape chunking needs, declared structurally (not by importing the type) so chunking stays the low-level boundary and `ai/knowledge` can depend on it with no runtime cycle.
 */
export interface ChunkableKnowledgeDocument {
  id: string;
  sourceType: SemanticChunk['sourceType'];
  sourceId: string;
  title: string;
  headerText: string;
  bodyText: string;
  page?: number;
  chapter?: string;
}

/**
 * Chunks ALREADY-ADAPTED canonical documents with real SHA-256 content identity. Production path: `KnowledgeDocument` is the semantic boundary, and only bounded chunking applies here.
 */
export async function createSemanticChunksFromKnowledgeDocumentsAsync(
  documents: ChunkableKnowledgeDocument[]
): Promise<SemanticChunk[]> {
  const syncChunks = createSemanticChunksFromKnowledgeDocuments(documents);
  return Promise.all(
    syncChunks.map(async (c) => ({
      ...c,
      contentHash: await computeSha256ContentHash(c.text)
    }))
  );
}

