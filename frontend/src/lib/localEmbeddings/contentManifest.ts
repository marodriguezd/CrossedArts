import { EMBEDDING_PIPELINE_VERSION } from './cache.ts';
import { computeContentHash, computeSha256ContentHash, type SemanticChunk } from './chunking.ts';

/**
 * Local content-identity manifest. Semantic retrieval needs each fragment's CURRENT hash to discard stale vectors; recomputing SHA-256 for the whole corpus on every query is correct but expensive.
 * Each fragment has a cheap deterministic SIGNATURE: on a match the previous SHA-256 is reused, on a change it is recomputed; fragments gone from the corpus are purged, and entry identity includes model and pipeline version.
 * Persisted in a DEDICATED IndexedDB (`CrossedArts_SemanticManifest`), separate from the vector store; without IndexedDB it degrades to memory under the same contract.
 */

const IDB_NAME = 'CrossedArts_SemanticManifest';
const IDB_VERSION = 1;
const STORE_NAME = 'chunk_hashes';

export interface ManifestEntry {
  key: string;
  chunkId: string;
  modelId: string;
  pipelineVersion: string;
  signature: string;
  contentHash: string;
}

export interface ResolveHashesResult {
  chunks: SemanticChunk[];
  recomputed: number;
  reused: number;
  purged: number;
}

export function buildManifestKey(modelId: string, pipelineVersion: string, chunkId: string): string {
  return `${modelId}::${pipelineVersion}::${chunkId}`;
}

/**
 * Deterministic, cheap signature of a text. NOT cryptographic: it only decides whether SHA-256 must be recomputed.
 */
export function computeContentSignature(text: string): string {
  return `${text.length}:${computeContentHash(text)}`;
}

class SemanticContentManifest {
  private memory = new Map<string, ManifestEntry>();
  private idbPromise: Promise<IDBDatabase> | null = null;
  /**
   * Identities already read from IndexedDB, keyed `modelId::pipelineVersion`. Loading is per identity, never global: a single boolean loaded only the FIRST identity, so resolving for another model recomputed every fragment despite the stored hashes.
   */
  private loadedScopes = new Set<string>();

  private scopeKey(modelId: string, pipelineVersion: string): string {
    return `${modelId}::${pipelineVersion}`;
  }

  private hasIndexedDB(): boolean {
    return typeof indexedDB !== 'undefined';
  }

  private openIDB(): Promise<IDBDatabase> {
    if (this.idbPromise) return this.idbPromise;
    this.idbPromise = this.openConnection().catch((err) => {
      this.idbPromise = null;
      throw err;
    });
    return this.idbPromise;
  }

  private openConnection(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          store.createIndex('modelPipeline', ['modelId', 'pipelineVersion'], { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  private async ensureLoaded(modelId: string, pipelineVersion: string): Promise<void> {
    const scope = this.scopeKey(modelId, pipelineVersion);
    if (this.loadedScopes.has(scope)) return;
    this.loadedScopes.add(scope);
    if (!this.hasIndexedDB()) return;
    try {
      const db = await this.openIDB();
      const entries = await new Promise<ManifestEntry[]>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const index = tx.objectStore(STORE_NAME).index('modelPipeline');
        const req = index.getAll(IDBKeyRange.only([modelId, pipelineVersion]));
        req.onsuccess = () => resolve((req.result as ManifestEntry[]) || []);
        req.onerror = () => resolve([]);
      });
      for (const entry of entries) this.memory.set(entry.key, entry);
    } catch {
      /* No usable IndexedDB: the in-memory manifest stays valid. */
    }
  }

  /**
   * Resolves each fragment's real `contentHash` by reusing the manifest.
   *
   * Correctness contract:
   *  - the returned SHA-256 ALWAYS matches the fragment's current text;
   *  - a fragment with no prior entry is fully computed;
   *  - a fragment whose signature changed recomputes its SHA-256 (invalidating
   *    ONLY its vectors);
   *  - a manifest fragment absent from the corpus is purged, so deleted
   *    material can never count as current.
   */
  public async resolveChunkHashes(
    chunks: SemanticChunk[],
    modelId: string,
    pipelineVersion: string = EMBEDDING_PIPELINE_VERSION
  ): Promise<ResolveHashesResult> {
    await this.ensureLoaded(modelId, pipelineVersion);

    const resolved: SemanticChunk[] = [];
    const seenKeys = new Set<string>();
    let recomputed = 0;
    let reused = 0;

    for (const chunk of chunks) {
      const key = buildManifestKey(modelId, pipelineVersion, chunk.chunkId);
      seenKeys.add(key);
      const signature = computeContentSignature(chunk.text);
      const cached = this.memory.get(key);

      if (cached && cached.signature === signature) {
        resolved.push({ ...chunk, contentHash: cached.contentHash });
        reused++;
        continue;
      }

      const contentHash = await computeSha256ContentHash(chunk.text);
      this.memory.set(key, { key, chunkId: chunk.chunkId, modelId, pipelineVersion, signature, contentHash });
      resolved.push({ ...chunk, contentHash });
      recomputed++;
    }

    let purged = 0;
    for (const [key, entry] of Array.from(this.memory.entries())) {
      if (entry.modelId !== modelId || entry.pipelineVersion !== pipelineVersion) continue;
      if (seenKeys.has(key)) continue;
      this.memory.delete(key);
      purged++;
    }

    await this.persist(modelId, pipelineVersion);

    return { chunks: resolved, recomputed, reused, purged };
  }

  private async persist(modelId: string, pipelineVersion: string): Promise<void> {
    if (!this.hasIndexedDB()) return;
    try {
      const db = await this.openIDB();
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const live = new Set<string>();
        for (const entry of this.memory.values()) {
          if (entry.modelId === modelId && entry.pipelineVersion === pipelineVersion) {
            live.add(entry.key);
            store.put(entry);
          }
        }
        // Purging only from memory left the deleted keys in IndexedDB: the next boot loaded and purged them again, so the manifest never actually shrank. Every stored key of THIS identity that the corpus no longer contains is deleted in the same transaction as the writes.
        if (store.indexNames.contains('modelPipeline')) {
          const index = store.index('modelPipeline');
          const cursorReq = index.openKeyCursor(IDBKeyRange.only([modelId, pipelineVersion]));
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor) return;
            if (!live.has(String(cursor.primaryKey))) store.delete(cursor.primaryKey);
            cursor.continue();
          };
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      /* The manifest is an optimization: if it is not persisted, it recomputes. */
    }
  }

  public async clear(modelId?: string, pipelineVersion?: string): Promise<void> {
    for (const [key, entry] of Array.from(this.memory.entries())) {
      if (modelId && entry.modelId !== modelId) continue;
      if (pipelineVersion && entry.pipelineVersion !== pipelineVersion) continue;
      this.memory.delete(key);
    }
    if (modelId && pipelineVersion) {
      this.loadedScopes.delete(this.scopeKey(modelId, pipelineVersion));
    } else if (modelId) {
      for (const scope of Array.from(this.loadedScopes)) {
        if (scope.startsWith(`${modelId}::`)) this.loadedScopes.delete(scope);
      }
    } else {
      this.loadedScopes.clear();
    }
    if (!this.hasIndexedDB()) return;
    try {
      const db = await this.openIDB();
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        if (modelId && pipelineVersion) {
          const index = store.index('modelPipeline');
          const req = index.openKeyCursor(IDBKeyRange.only([modelId, pipelineVersion]));
          req.onsuccess = () => {
            const cursor = req.result;
            if (!cursor) return;
            store.delete(cursor.primaryKey);
            cursor.continue();
          };
        } else {
          store.clear();
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
    }
  }

  public close(): void {
    if (this.idbPromise) {
      this.idbPromise.then(db => { try { db.close(); } catch { /* already closed */ } })
        .catch(() => { /* never opened */ });
      this.idbPromise = null;
    }
  }

  public snapshot(): ManifestEntry[] {
    return Array.from(this.memory.values());
  }
}

export const semanticContentManifest = new SemanticContentManifest();
