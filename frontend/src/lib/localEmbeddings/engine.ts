import { DEFAULT_EMBEDDING_MODEL_ID, getEmbeddingModelById, type EmbeddingModelDefinition } from './registry.ts';
import {
  detectEmbeddingCapabilities,
  type EmbeddingCapabilitiesReport,
  type EmbeddingRuntimeBackend
} from './capabilities.ts';

export type { EmbeddingRuntimeBackend, EmbeddingCapabilitiesReport };
import { isWebGpuFatalError } from '../localLlm/capabilities.ts';
import { embeddingCache, EMBEDDING_PIPELINE_VERSION, expectedDimensionsForModel } from './cache.ts';
import { configureOnnxRuntimeWasm } from './ortRuntime.ts';
import type { SemanticChunk } from './chunking.ts';

export type EmbeddingEngineStatus =
  | 'disabled'
  | 'checking'
  | 'unsupported'
  | 'idle'
  | 'loading'
  | 'ready'
  | 'embedding'
  | 'error'
  | 'unloading';

export interface EmbeddingProgress {
  progress: number;
  text: string;
}

export function vectorNorm(v: number[]): number {
  let sumSq = 0;
  for (let i = 0; i < v.length; i++) {
    sumSq += v[i] * v[i];
  }
  return Math.sqrt(sumSq);
}

export function l2NormalizeVector(v: number[], expectedDimensions?: number): number[] {
  if (!v || v.length === 0) {
    throw new Error('Vector inválido: no puede estar vacío');
  }
  if (expectedDimensions !== undefined && v.length !== expectedDimensions) {
    throw new Error(`Vector inválido: se esperaban exactamente ${expectedDimensions} dimensiones, recibidas ${v.length}`);
  }
  for (let i = 0; i < v.length; i++) {
    if (!Number.isFinite(v[i])) {
      throw new Error(`Vector contiene valor no finito en el índice ${i}: ${v[i]}`);
    }
  }
  const norm = vectorNorm(v);
  if (norm === 0 || !Number.isFinite(norm)) {
    throw new Error('Vector con norma nula o inválida no puede ser normalizado');
  }
  return v.map(val => val / norm);
}

/**
 * Norms memoized per vector object: cached entry vectors are stable objects reused across queries, so the norm is computed once.
 * A `WeakMap` never keeps a vector alive on its own.
 */
const VECTOR_NORMS = new WeakMap<object, number>();

function memoizedNorm(v: number[]): number {
  const cached = VECTOR_NORMS.get(v);
  if (cached !== undefined) return cached;
  const norm = vectorNorm(v);
  VECTOR_NORMS.set(v, norm);
  return norm;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dotProduct = 0;
  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
  }
  const normA = memoizedNorm(a);
  const normB = memoizedNorm(b);
  if (normA === 0 || normB === 0) return 0;
  return dotProduct / (normA * normB);
}

function stripKnownEmbeddingPrefix(text: string): string {
  return text.replace(
    /^(query:\s+|passage:\s+|task:\s+search result \| query:\s+|title:\s+none \| text:\s+)/i,
    ''
  );
}

/**
 * Thrown when an in-flight operation lost its load session (`unload()` or a newer `loadModel()` won).
 * Kept distinct from a real failure: the current state — possibly a healthy newer load — must not be reported as an error.
 */
export class EmbeddingCancelledError extends Error {
  constructor(message = 'Operación de embeddings cancelada: la sesión de carga cambió.') {
    super(message);
    this.name = 'EmbeddingCancelledError';
  }
}

export interface EmbeddingPipelineRequest {
  modelId: string;
  dtype: NonNullable<EmbeddingModelDefinition['preferredDtype']>;
  device: 'webgpu' | 'wasm';
  onProgress: (item: any) => void;
}

/**
 * Transformers.js pipeline factory: the single injection point. The default lazily imports `@huggingface/transformers`; tests can swap the real download for a fake.
 */
export type EmbeddingPipelineFactory = (request: EmbeddingPipelineRequest) => Promise<any>;

const defaultEmbeddingPipelineFactory: EmbeddingPipelineFactory = async ({ modelId, dtype, device, onProgress }) => {
  const { pipeline, env } = await import('@huggingface/transformers');

  env.allowLocalModels = false;
  env.useBrowserCache = true;
  env.useWasmCache = false;
  // ONNX Runtime is served from this same origin (never a CDN).
  // `proxy` moves the CPU forward pass into ORT's own worker so the main thread keeps painting; only for `wasm` (the proxy refuses non-CPU tensors) and only where a document exists.
  configureOnnxRuntimeWasm(env, {
    baseUri: typeof document !== 'undefined' ? document.baseURI : undefined,
    proxy: device === 'wasm'
  });

  return pipeline('feature-extraction', modelId, {
    dtype,
    device,
    progress_callback: onProgress
  });
};

/**
 * Device a model must load on. Rules, in order: a registry `preferredBackend` wins whenever the env supports it; otherwise the detected capability decides.
 */
function resolveEmbeddingDevice(
  modelDef: EmbeddingModelDefinition,
  caps: EmbeddingCapabilitiesReport
): 'webgpu' | 'wasm' {
  const preferred = modelDef.preferredBackend ?? (caps.backend === 'webgpu' ? 'webgpu' : 'wasm');
  if (preferred === 'webgpu' && caps.backend !== 'webgpu') return 'wasm';
  return preferred;
}

export class LocalEmbeddingEngine {
  private pipelineInstance: any = null;
  private currentModelId: string | null = null;
  private status: EmbeddingEngineStatus = 'idle';
  private lastError: string | null = null;
  private backend: EmbeddingRuntimeBackend = 'none';
  private progress: EmbeddingProgress = { progress: 0, text: '' };
  private listeners: Set<(status: EmbeddingEngineStatus, progress: EmbeddingProgress) => void> = new Set();
  private loadPromise: Promise<void> | null = null;
  /**
   * Load-session id, bumped on every `loadModel()`/`unload()`. Async continuations check their session is still current before touching state, so a stale load can never overwrite a newer one or revive an unloaded instance.
   */
  private loadSessionId: number = 0;
  private currentJobId: number = 0;
  private dirtyPending: boolean = false;
  /**
   * Last pipeline factory used by `loadModel`: an inference-time WebGPU failure rebuilds the pipeline on CPU with it, without re-running detection.
   */
  private lastPipelineFactory: EmbeddingPipelineFactory | null = null;

  public markDirty(): void {
    this.dirtyPending = true;
  }

  public isDirty(): boolean {
    return this.dirtyPending;
  }

  public clearDirty(): void {
    this.dirtyPending = false;
  }

  public cancelIndexing(): void {
    this.currentJobId++;
    if (this.status === 'embedding') {
      this.status = 'ready';
      this.notify();
    }
  }

  public getStatus(): EmbeddingEngineStatus {
    return this.status;
  }

  public getLoadedModelId(): string | null {
    return this.currentModelId;
  }

  public getLastError(): string | null {
    return this.lastError;
  }

  public getProgress(): EmbeddingProgress {
    return this.progress;
  }

  public getBackend(): EmbeddingRuntimeBackend {
    return this.backend;
  }

  public subscribe(listener: (status: EmbeddingEngineStatus, progress: EmbeddingProgress) => void): () => void {
    this.listeners.add(listener);
    listener(this.status, this.progress);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    for (const listener of this.listeners) {
      try {
        listener(this.status, this.progress);
      } catch (err) {
        console.error('Error en listener de embedding engine:', err);
      }
    }
  }

  /**
   * `options` is the injection point for deterministic envs (tests): it can replace capability detection and/or the pipeline factory without downloading the model.
   */
  public async loadModel(
    modelId: string = DEFAULT_EMBEDDING_MODEL_ID,
    options?: {
      detectCapabilities?: () => Promise<EmbeddingCapabilitiesReport>;
      createPipeline?: EmbeddingPipelineFactory;
    }
  ): Promise<void> {
    if (this.status === 'ready' && this.currentModelId === modelId && this.pipelineInstance) {
      return;
    }

    // Load of the SAME model already in flight: share the promise (one download).
    if (this.loadPromise && this.currentModelId === modelId && (this.status === 'loading' || this.status === 'checking')) {
      return this.loadPromise;
    }

    const sessionId = ++this.loadSessionId;
    this.currentModelId = modelId;
    this.loadPromise = (async () => {
      this.status = 'checking';
      this.lastError = null;
      this.notify();

      let caps: EmbeddingCapabilitiesReport;
      try {
        caps = await (options?.detectCapabilities ?? detectEmbeddingCapabilities)();
      } catch (err: any) {
        if (sessionId !== this.loadSessionId) return;
        // Detection itself can fail: every terminal state must stay reachable, or the engine sits at 'checking' forever, announcing a model that will never load.
        this.status = 'error';
        this.lastError = err?.message || 'Error detectando las capacidades de ejecución.';
        this.currentModelId = null;
        this.notify();
        throw err;
      }
      if (sessionId !== this.loadSessionId) return; // session superseded during detection

      // `currentModelId` is what the vector cache and the embedding backups key on, so it is cleared on every path that ends WITHOUT a usable pipeline: reporting the requested id would send readers looking for vectors of a model that owns none.
      if (caps.state !== 'supported') {
        this.status = 'unsupported';
        this.lastError = 'Entorno sin soporte para ejecución de embeddings.';
        this.currentModelId = null;
        this.notify();
        throw new Error(this.lastError);
      }

      const modelDef = getEmbeddingModelById(modelId);
      if (!modelDef) {
        this.status = 'error';
        this.lastError = `Modelo de embedding desconocido: ${modelId}`;
        this.currentModelId = null;
        this.notify();
        throw new Error(this.lastError);
      }

      const device = resolveEmbeddingDevice(modelDef, caps);
      const dtype = modelDef.preferredDtype ?? 'q8';
      const createPipeline = options?.createPipeline ?? defaultEmbeddingPipelineFactory;
      this.lastPipelineFactory = createPipeline;
      // Stale-session callbacks are ignored: they cannot overwrite a newer load's progress or state.
      const onProgress = (item: any) => {
        if (sessionId !== this.loadSessionId) return;
        if (item.status === 'progress' && item.progress !== undefined) {
          this.progress = {
            progress: Math.round(item.progress),
            text: `Descargando artefacto ONNX: ${item.file || ''}`
          };
          this.notify();
        }
      };

      // Two pipelines never coexist: the previous one is disposed before replacing.
      await this.disposePipeline(this.pipelineInstance);
      if (sessionId !== this.loadSessionId) return;
      this.pipelineInstance = null;

      this.backend = device;
      this.status = 'loading';
      this.progress = { progress: 0, text: 'Iniciando pipeline de embeddings...' };
      this.notify();

      let pipe: any;
      try {
        try {
          pipe = await createPipeline({ modelId, dtype, device, onProgress });
        } catch (deviceErr: any) {
          if (sessionId !== this.loadSessionId) return;
          // Retry only when the FAILED attempt ran on WebGPU.
          if (device === 'webgpu') {
            console.warn('Fallo inicializando embeddings en WebGPU, aplicando fallback a CPU/WASM:', deviceErr);
            pipe = await createPipeline({ modelId, dtype, device: 'wasm', onProgress });
            if (sessionId === this.loadSessionId) this.backend = 'wasm';
          } else {
            throw deviceErr;
          }
        }
      } catch (err: any) {
        if (sessionId !== this.loadSessionId) return;
        this.status = 'error';
        this.lastError = err?.message || 'Error cargando modelo de embeddings.';
        this.pipelineInstance = null;
        // The previous pipeline was already disposed above, so nothing is
        // loaded: the id must not survive as a phantom identity for the cache.
        this.currentModelId = null;
        this.notify();
        throw err;
      }

      if (sessionId !== this.loadSessionId) {
        await this.disposePipeline(pipe);
        return;
      }

      this.pipelineInstance = pipe;
      this.status = 'ready';
      this.lastError = null;
      this.progress = { progress: 100, text: 'Modelo de embeddings listo.' };
      this.notify();
    })();

    try {
      await this.loadPromise;
    } finally {
      if (sessionId === this.loadSessionId) {
        this.loadPromise = null;
      }
    }
  }

  /**
   * Disposes a pipeline: never throws, accepts `null`. The only teardown routine, so native-instance lifecycle lives in one place.
   */
  private async disposePipeline(pipe: any): Promise<void> {
    if (!pipe || typeof pipe.dispose !== 'function') return;
    try {
      await pipe.dispose();
    } catch {
      /* dispose must never mask the operation result */
    }
  }

  /**
   * One forward pass, degrading WebGPU -> CPU/WASM ONCE when the device itself fails (shader validation, lost device, GPU memory).
   *
   * Creating the pipeline successfully does not guarantee it can run. A second
   * failure is a real error and propagates.
   */
  private async runPipeline(input: string, modelId: string): Promise<any> {
    // The pipeline belongs to the load session that created it: an `unload()`
    // or a newer `loadModel()` interleaved with a slow CPU fallback must win.
    const sessionId = this.loadSessionId;
    try {
      return await this.pipelineInstance(input, { pooling: 'mean', normalize: false });
    } catch (err) {
      if (this.backend !== 'webgpu' || !isWebGpuFatalError(err) || !this.lastPipelineFactory) {
        throw err;
      }
      if (sessionId !== this.loadSessionId) throw new EmbeddingCancelledError();
      console.warn('Inferencia de embeddings en WebGPU falló; se reintenta en CPU/WASM:', err);

      // Detached BEFORE the await: a superseding load installs its own instance
      // meanwhile, and it must never be disposed on this one's behalf.
      const failedPipeline = this.pipelineInstance;
      this.pipelineInstance = null;
      await this.disposePipeline(failedPipeline);
      if (sessionId !== this.loadSessionId) throw new EmbeddingCancelledError();

      const modelDef = getEmbeddingModelById(modelId);

      const cpuPipeline = await this.lastPipelineFactory({
        modelId,
        dtype: modelDef?.preferredDtype ?? 'q8',
        device: 'wasm',
        onProgress: () => undefined
      });

      // A fallback resolving after the session changed is an ORPHAN: publishing it would make later vectors come from the wrong pipeline while stored under the new model's identity.
      if (sessionId !== this.loadSessionId) {
        await this.disposePipeline(cpuPipeline);
        throw new EmbeddingCancelledError();
      }

      this.pipelineInstance = cpuPipeline;
      this.backend = 'wasm';
      this.notify();

      return await cpuPipeline(input, { pooling: 'mean', normalize: false });
    }
  }

  /**
   * Embeds text with the ACTIVE model, applying the registry model prefix (`queryPrefix`/`documentPrefix`) and unnormalized 'mean' pooling.
   */
  public async embedText(text: string, isQuery: boolean = true): Promise<number[]> {
    const modelId = this.currentModelId ?? DEFAULT_EMBEDDING_MODEL_ID;
    return this.embedTextForModel(modelId, text, isQuery);
  }

  /**
   * Embeds with one CONCRETE model identity: fails when the active model is no longer that one, so the returned vector always matches the identity the caller will cache it under.
   */
  private async embedTextForModel(modelId: string, text: string, isQuery: boolean): Promise<number[]> {
    if (this.status !== 'ready' || !this.pipelineInstance) {
      throw new Error('El motor de embeddings no está listo. Carga el modelo antes de generar vectores.');
    }
    if (this.currentModelId !== modelId) {
      throw new Error('La indexación fue cancelada: el modelo activo cambió durante el proceso.');
    }

    this.status = 'embedding';
    this.notify();

    try {
      const modelDef = getEmbeddingModelById(modelId);
      if (!modelDef) throw new Error(`Modelo de embedding desconocido: ${modelId}`);

      const body = stripKnownEmbeddingPrefix(text.trim());
      const prefix = isQuery ? (modelDef.queryPrefix ?? '') : (modelDef.documentPrefix ?? '');
      const formattedInput = `${prefix}${body}`;

      const output = await this.runPipeline(formattedInput, modelId);

      const rawVector = Array.from(output.data as Float32Array | number[]);
      if (rawVector.length < modelDef.dimension) {
        throw new Error(
          `Embedding inválido: el modelo ${modelId} debería producir al menos ${modelDef.dimension} dimensiones y produjo ${rawVector.length}`
        );
      }

      const outputDimension = modelDef.outputDimension ?? modelDef.dimension;
      const truncatedVector = rawVector.slice(0, outputDimension);
      const vector = l2NormalizeVector(truncatedVector, outputDimension);

      // A model switch mid-compute owns the state: this path neither reverts to 'ready' nor flags 'error' on an identity no longer active.
      if (this.currentModelId === modelId) {
        this.status = 'ready';
        this.notify();
      }
      return vector;
    } catch (err: any) {
      if (err instanceof EmbeddingCancelledError) throw err;
      if (this.currentModelId === modelId) {
        this.status = 'error';
        this.lastError = err?.message || 'Error generando embedding.';
        this.notify();
      }
      throw err;
    }
  }

  /**
   * Purges vectors from non-active models/pipelines while preparing the semantic index: switching embedding models invalidates prior entries. Never throws, so a failed purge cannot block indexing.
   */
  public async pruneStaleCache(activeModelId?: string): Promise<number> {
    const modelId = activeModelId || this.currentModelId || DEFAULT_EMBEDDING_MODEL_ID;
    try {
      return await embeddingCache.pruneOtherModels(modelId, EMBEDDING_PIPELINE_VERSION);
    } catch {
      return 0;
    }
  }

  /**
   * Incrementally and asynchronously indexes a chunk set via the IndexedDB cache.
   * Guards against concurrent indexing races and supports instant cancellation.
   */
  public async indexChunks(
    chunks: SemanticChunk[],
    onProgress?: (indexed: number, total: number) => void
  ): Promise<number> {
    if (this.status !== 'ready' || !this.pipelineInstance) {
      throw new Error('El motor de embeddings debe estar listo para indexar contenido.');
    }

    const modelId = this.currentModelId || DEFAULT_EMBEDDING_MODEL_ID;
    const jobId = ++this.currentJobId;
    let newlyIndexed = 0;

    const assertJobCurrent = () => {
      if (this.currentJobId !== jobId || this.currentModelId !== modelId) {
        throw new Error('Indexación cancelada o reemplazada por una nueva solicitud.');
      }
    };

    for (let i = 0; i < chunks.length; i++) {
      assertJobCurrent();

      const chunk = chunks[i];
      const cached = await embeddingCache.getEntry(chunk.chunkId, modelId);

      if (
        cached &&
        cached.modelId === modelId &&
        cached.pipelineVersion === EMBEDDING_PIPELINE_VERSION &&
        cached.contentHash === chunk.contentHash &&
        Array.isArray(cached.vector) &&
        cached.vector.length === expectedDimensionsForModel(modelId)
      ) {
        if (onProgress) onProgress(i + 1, chunks.length);
        continue;
      }

      const vector = await this.embedTextForModel(modelId, chunk.text, false);

      assertJobCurrent();

      await embeddingCache.setEntry({
        chunkId: chunk.chunkId,
        sourceType: chunk.sourceType,
        sourceId: chunk.sourceId,
        title: chunk.title,
        text: chunk.text,
        contentHash: chunk.contentHash,
        modelId,
        pipelineVersion: EMBEDDING_PIPELINE_VERSION,
        dimensions: vector.length,
        vector,
        updatedAt: Date.now(),
        // Provenance travels WITH the vector: fusion and scoped retrieval read
        // it from the cache entry, not from a guess based on `sourceType`.
        substantive: chunk.substantive === true,
        resourceId: chunk.resourceId,
        lessonId: chunk.lessonId
      });

      newlyIndexed++;
      if (onProgress) onProgress(i + 1, chunks.length);

      await new Promise(r => setTimeout(r, 0));
    }

    // A cancelled pass throws above and never reaches this sweep, so the cache
    // is only reconciled against a corpus that was fully visited.
    await this.pruneChunksNotInCorpus(chunks, modelId);

    return newlyIndexed;
  }

  /**
   * Frees the vectors of material that no longer exists. ONE reconcile point instead of a hook on every delete path: the live fragment set is exactly what this pass indexed.
   */
  public async pruneChunksNotInCorpus(
    chunks: SemanticChunk[],
    modelId?: string
  ): Promise<number> {
    const activeModelId = modelId || this.currentModelId || DEFAULT_EMBEDDING_MODEL_ID;
    try {
      return await embeddingCache.pruneChunksNotIn(
        new Set(chunks.map(chunk => chunk.chunkId)),
        activeModelId,
        EMBEDDING_PIPELINE_VERSION
      );
    } catch {
      return 0;
    }
  }

  public async unload(): Promise<void> {
    this.loadSessionId++;
    this.loadPromise = null;

    this.status = 'unloading';
    this.notify();

    const pipe = this.pipelineInstance;
    this.pipelineInstance = null;
    await this.disposePipeline(pipe);

    this.currentModelId = null;
    this.backend = 'none';
    this.status = 'idle';
    this.progress = { progress: 0, text: '' };
    this.lastError = null;
    this.notify();
  }
}

export const localEmbeddingEngine = new LocalEmbeddingEngine();
