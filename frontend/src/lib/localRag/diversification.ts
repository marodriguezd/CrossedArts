import type { RetrievedDocument } from './types.ts';

/**
 * Canonical source-diversification policy. This module is the ONLY diversification implementation in the RAG pipeline: production retrieval consumes it directly, so no second parallel policy can contradict the maximum chunks per source.
 */

export const DEFAULT_MAX_CHUNKS_PER_SOURCE = 2;

export interface DiversificationPolicy {
  maxChunksPerSource?: number;
  /**
   * Optional cap on total results. When omitted NO truncation happens: trimming to `limit` belongs to retrieval, not to the diversity policy.
   */
  maxTotalResults?: number;
}

const CHUNK_PART_SUFFIX = /_p\d+$/;

/**
 * BASE source id: the real artifact the chunk belongs to. It is the key that enforces «at most N chunks per source». Counting by chunk id would let one long lesson (`lesson_abc`, `lesson_abc_p2`, `lesson_abc_p3`) monopolize the result.
 */
export function resolveBaseSourceKey(
  doc: Pick<RetrievedDocument, 'id'> & { chunkKey?: string }
): string {
  const raw = String(doc.id ?? doc.chunkKey ?? '');
  return raw.replace(CHUNK_PART_SUFFIX, '');
}

export function diversifyResults(
  documents: RetrievedDocument[],
  policy: DiversificationPolicy = {}
): RetrievedDocument[] {
  const maxPerSource = Math.max(1, policy.maxChunksPerSource ?? DEFAULT_MAX_CHUNKS_PER_SOURCE);
  const maxTotal = policy.maxTotalResults ?? Number.POSITIVE_INFINITY;

  const sourceCount = new Map<string, number>();
  const diversified: RetrievedDocument[] = [];

  for (const doc of documents) {
    // Checked BEFORE the push: with the check after it, `maxTotalResults: 0`
    // still returned one document (the cap was applied to the NEXT iteration)
    // and every other cap overshot by exactly one.
    if (diversified.length >= maxTotal) break;

    const baseSourceKey = resolveBaseSourceKey(doc);
    const currentCount = sourceCount.get(baseSourceKey) || 0;

    if (currentCount < maxPerSource) {
      diversified.push(doc);
      sourceCount.set(baseSourceKey, currentCount + 1);
    }
  }

  return diversified;
}
