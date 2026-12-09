import { domainEntitiesToKnowledgeDocuments } from '../../ai/knowledge/adapters.ts';
import type { DomainKnowledgeEntities } from '../../ai/knowledge/types.ts';
import {
  createSemanticChunksFromKnowledgeDocumentsAsync,
  type SemanticChunk
} from './chunking.ts';
import { semanticContentManifest } from './contentManifest.ts';
import { DEFAULT_EMBEDDING_MODEL_ID } from './registry.ts';
import { platformAdapter } from '../../platform/index.ts';

/**
 * Semantic-corpus construction. Canonical indexing boundary: domain entities (DAO/SQLite) -> `KnowledgeDocument` (ai/knowledge/adapters.ts) -> bounded semantic chunking -> vectors (embeddings) -> retrieval.
 * Everything entering the semantic pipeline goes through `KnowledgeDocument`: the only abstraction that knows provenance, hierarchy, and canonical text. The text and fragment ids produced here are IDENTICAL to those of direct chunking over domain entities, so changing the boundary alters no retrieval result and invalidates no already-cached vectors.
 */

export interface SemanticCorpusResult {
  chunks: SemanticChunk[];
  recomputedHashes: number;
  reusedHashes: number;
  purgedHashes: number;
}

/**
 * Builds the full semantic corpus from domain entities.
 *
 * Content identity resolves through the local manifest: unchanged documents
 * reuse their SHA-256 and only modified ones recompute theirs, invalidating
 * just their own fragments.
 */
export async function buildSemanticCorpus(
  entities: DomainKnowledgeEntities,
  modelId: string = DEFAULT_EMBEDDING_MODEL_ID
): Promise<SemanticCorpusResult> {
  const documents = domainEntitiesToKnowledgeDocuments(entities);
  const chunks = await createSemanticChunksFromKnowledgeDocumentsAsync(documents);
  const resolved = await semanticContentManifest.resolveChunkHashes(chunks, modelId);
  return {
    chunks: resolved.chunks,
    recomputedHashes: resolved.recomputed,
    reusedHashes: resolved.reused,
    purgedHashes: resolved.purged
  };
}

/**
 * Memoized `chunkId -> contentHash` map, keyed by data revision + model. Rebuilding the whole corpus on EVERY semantic query was the dominant cost of retrieval. The map is derived data, invalidated whenever the database changes: `getDataRevision()` advances on every persist, reload and import.
 */
let chunkHashMapCache: { key: string; map: Map<string, string> } | null = null;

export function invalidateCurrentChunkHashes(): void {
  chunkHashMapCache = null;
}

/**
 * CURRENT `chunkId -> contentHash` map of the corpus, used to validate cached vectors. A fragment missing from the map counts as stale.
 */
export async function buildCurrentChunkHashes(
  entities: DomainKnowledgeEntities,
  modelId: string = DEFAULT_EMBEDDING_MODEL_ID
): Promise<Map<string, string>> {
  const key = `${platformAdapter.getDataRevision()}::${modelId}`;
  if (chunkHashMapCache && chunkHashMapCache.key === key) return chunkHashMapCache.map;

  const corpus = await buildSemanticCorpus(entities, modelId);
  const map = new Map(corpus.chunks.map(chunk => [chunk.chunkId, chunk.contentHash]));
  chunkHashMapCache = { key, map };
  return map;
}
