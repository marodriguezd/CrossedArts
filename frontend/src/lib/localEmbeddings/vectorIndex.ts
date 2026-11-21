export interface VectorMatch {
  id: string;
  score: number;
  metadata?: Record<string, any>;
}

export interface VectorIndexItem {
  id: string;
  vector: Float32Array | number[];
  metadata?: Record<string, any>;
}

export interface VectorSearchOptions {
  limit?: number;
  minSimilarity?: number;
  filter?: (metadata?: Record<string, any>) => boolean;
}

export interface VectorIndex {
  search(queryVector: Float32Array | number[], options?: VectorSearchOptions): VectorMatch[];
  upsert(item: VectorIndexItem): void;
  upsertBatch(items: VectorIndexItem[]): void;
  delete(id: string): void;
  clear(): void;
  size(): number;
}

/**
 * Optimized in-memory VectorIndex using a single contiguous Float32Array slab
 * plus precomputed inverse L2 norms for fast cosine-similarity search with
 * zero per-candidate allocations or sqrt calls.
 */
export class MemoryVectorIndex implements VectorIndex {
  private dimension: number;
  private count: number = 0;
  private capacity: number;
  private vectors: Float32Array;
  private invNorms: Float32Array;
  private ids: string[] = [];
  private metas: Array<Record<string, any> | undefined> = [];
  private idToSlot: Map<string, number> = new Map();

  constructor(dimension: number = 256, initialCapacity: number = 64) {
    this.dimension = dimension;
    this.capacity = Math.max(8, initialCapacity);
    this.vectors = new Float32Array(this.capacity * this.dimension);
    this.invNorms = new Float32Array(this.capacity);
  }

  public size(): number {
    return this.count;
  }

  private ensureCapacity(minSlots: number): void {
    if (minSlots <= this.capacity) return;
    let nextCap = this.capacity;
    while (nextCap < minSlots) nextCap *= 2;
    const nextVectors = new Float32Array(nextCap * this.dimension);
    nextVectors.set(this.vectors.subarray(0, this.count * this.dimension));
    const nextInvNorms = new Float32Array(nextCap);
    nextInvNorms.set(this.invNorms.subarray(0, this.count));
    this.vectors = nextVectors;
    this.invNorms = nextInvNorms;
    this.capacity = nextCap;
  }

  public upsert(item: VectorIndexItem): void {
    const vec = item.vector;
    if (vec.length !== this.dimension) {
      throw new Error(`Dimensión de vector incompatible: se esperaba ${this.dimension}, se recibió ${vec.length}`);
    }

    let slot = this.idToSlot.get(item.id);
    if (slot === undefined) {
      slot = this.count;
      this.ensureCapacity(slot + 1);
      this.count += 1;
      this.idToSlot.set(item.id, slot);
    }

    const offset = slot * this.dimension;
    let normSq = 0;
    for (let i = 0; i < this.dimension; i++) {
      const v = vec[i];
      this.vectors[offset + i] = v;
      normSq += v * v;
    }

    this.invNorms[slot] = normSq > 0 ? 1 / Math.sqrt(normSq) : 0;
    this.ids[slot] = item.id;
    this.metas[slot] = item.metadata;
  }

  public upsertBatch(items: VectorIndexItem[]): void {
    if (items.length === 0) return;
    this.ensureCapacity(this.count + items.length);
    for (let i = 0; i < items.length; i++) {
      this.upsert(items[i]);
    }
  }

  public delete(id: string): void {
    const slot = this.idToSlot.get(id);
    if (slot === undefined) return;
    const lastSlot = this.count - 1;
    if (slot !== lastSlot) {
      const dstOffset = slot * this.dimension;
      const srcOffset = lastSlot * this.dimension;
      this.vectors.copyWithin(dstOffset, srcOffset, srcOffset + this.dimension);
      this.invNorms[slot] = this.invNorms[lastSlot];
      const movedId = this.ids[lastSlot];
      this.ids[slot] = movedId;
      this.metas[slot] = this.metas[lastSlot];
      this.idToSlot.set(movedId, slot);
    }
    this.ids.pop();
    this.metas.pop();
    this.idToSlot.delete(id);
    this.count -= 1;
  }

  public clear(): void {
    this.count = 0;
    this.ids.length = 0;
    this.metas.length = 0;
    this.idToSlot.clear();
  }

  public search(
    queryVector: Float32Array | number[],
    options: VectorSearchOptions = {}
  ): VectorMatch[] {
    const limit = options.limit ?? 10;
    const minSim = options.minSimilarity ?? -1.0;
    const dim = this.dimension;

    if (queryVector.length !== dim) {
      throw new Error(`Dimensión de vector de búsqueda incompatible: se esperaba ${dim}, se recibió ${queryVector.length}`);
    }
    if (limit <= 0 || this.count === 0) return [];

    const q = queryVector instanceof Float32Array
      ? queryVector
      : new Float32Array(queryVector);

    let normQ = 0;
    for (let i = 0; i < dim; i++) {
      normQ += q[i] * q[i];
    }
    const queryInvNorm = normQ > 0 ? 1 / Math.sqrt(normQ) : 0;

    const filter = options.filter;
    const vectors = this.vectors;
    const invNorms = this.invNorms;
    const matches: VectorMatch[] = [];

    for (let slot = 0; slot < this.count; slot++) {
      const meta = this.metas[slot];
      if (filter && !filter(meta)) {
        continue;
      }

      const vInvNorm = invNorms[slot];
      let score = 0;
      if (queryInvNorm > 0 && vInvNorm > 0) {
        const offset = slot * dim;
        let dot = 0;
        for (let i = 0; i < dim; i++) {
          dot += q[i] * vectors[offset + i];
        }
        score = dot * queryInvNorm * vInvNorm;
      }

      if (score >= minSim) {
        matches.push({ id: this.ids[slot], score, metadata: meta });
      }
    }

    return matches
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
      .slice(0, limit);
  }
}
