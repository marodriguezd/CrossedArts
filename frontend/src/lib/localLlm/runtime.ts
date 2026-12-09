export type RuntimeBackend = 'webgpu' | 'wasm' | 'none';

export type RuntimeStatus =
  | 'disabled'
  | 'checking'
  | 'unsupported'
  | 'idle'
  | 'loading'
  | 'ready'
  | 'generating'
  | 'error'
  | 'unloading';

export interface RuntimeLoadingProgress {
  progress: number;
  text: string;
  timeElapsed?: number;
}

export type RuntimeProgressCallback = (progress: RuntimeLoadingProgress) => void;

export interface GenerationOptions {
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  /**
   * STREAMING CONTRACT (single one for all backends): each invocation delivers a DELTA — only the new text, never the accumulated text nor the full final answer. Backends that naturally produce accumulated snapshots go through `DeltaStream` (below).
   */
  onChunk?: (delta: string) => void;
  /**
   * REPLACEMENT EVENT: the backend rewrote text already delivered. Deltas are append-only and cannot un-send characters, so the retraction travels as a replacement; the delta contract is unchanged.
   */
  onReplace?: (text: string) => void;
  signal?: AbortSignal;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * Local Model Runtime abstraction (WebLLM, Transformers.js WASM, WebGPU). `generate()` is the canonical generation API; historic names exist only as thin aliases.
 */
export interface LocalModelRuntime {
  loadModel(modelId: string, onProgress?: RuntimeProgressCallback): Promise<void>;
  unload(): Promise<void>;
  generate(messages: ChatMessage[], options?: GenerationOptions): Promise<string>;
  /**
   * Compatibility alias of `generate`, with the same delta streaming contract.
   */
  generateChat?(
    messages: ChatMessage[],
    options?: GenerationOptions & { stream?: boolean }
  ): Promise<string>;
  generateStream?(messages: ChatMessage[], options?: GenerationOptions): AsyncIterable<string>;
  getStatus(): RuntimeStatus;
  getLoadedModelId(): string | null;
  getBackend(): RuntimeBackend;
  getLastError(): string | null;
  getProgress(): RuntimeLoadingProgress;
  subscribe(listener: (status: RuntimeStatus, progress: RuntimeLoadingProgress) => void): () => void;
}

/**
 * Delta emitter for backends that can only produce ACCUMULATED text: it turns snapshots into real deltas and, when the consumer accepts replacement events, keeps the streamed text equal to the backend's current text.
 */
export class DeltaStream {
  private emitted = '';
  private pendingWhitespace = '';
  /**
   * What the consumer currently holds: the deltas emitted since the last replacement (all of them when none happened).
   */
  private readonly chunks: string[] = [];
  private readonly onChunk: (delta: string) => void;
  private readonly onReplace?: (text: string) => void;
  private readonly normalize: (text: string) => string;

  constructor(
    onChunk: (delta: string) => void,
    normalize?: (text: string) => string,
    onReplace?: (text: string) => void
  ) {
    this.onChunk = onChunk;
    this.onReplace = onReplace;
    // MARKER normalization, not whitespace: outer trimming applies once over the
    // final answer, not on every snapshot (otherwise a word split would lose the
    // space joining it to the next one).
    this.normalize = normalize ?? stripTemplateMarkers;
  }

  /**
   * Ingests a snapshot (accumulated or delta) and emits ONLY what is new.
   *
   * Trailing whitespace is HELD BACK until more content arrives (or `finish`),
   * so a word split does not force emitting a space that the next snapshot
   * would have to retract.
   */
  push(snapshot: string): void {
    const normalized = this.normalize(snapshot);
    if (normalized === this.emitted) return;

    const extendsEmitted =
      normalized.length > this.emitted.length && normalized.startsWith(this.emitted);

    if (!extendsEmitted) {
      if (this.tryReplace(normalized)) return;
      if (normalized.length <= this.emitted.length) return;

      const commonPrefix = commonPrefixLength(normalized, this.emitted);
      this.emitted = normalized;
      this.pendingWhitespace = '';
      this.emit(normalized.slice(commonPrefix));
      return;
    }

    const diff = normalized.slice(this.emitted.length);
    this.emitted = normalized;

    const trailing = diff.length - diff.replace(/\s+$/, '').length;
    if (trailing === diff.length) {
      this.pendingWhitespace += diff;
      return;
    }

    const head = this.pendingWhitespace + diff.slice(0, diff.length - trailing);
    this.pendingWhitespace = diff.slice(diff.length - trailing);
    this.emit(head);
  }

  /**
   * Closes the stream and REPAIRS a non-monotonic one: whatever the backend rewrote, a consumer that honors replacements ends this call holding exactly `finalText`.
   */
  finish(finalText: string): void {
    const normalized = this.normalize(finalText);
    if (normalized !== this.emitted && !normalized.startsWith(this.emitted)) {
      if (this.tryReplace(normalized)) return;
    }
    this.push(normalized);
    this.pendingWhitespace = '';
  }

  /**
   * Announces a replacement when the consumer accepts them. Returns whether it happened, so callers know whether they still owe the append-only fallback.
   */
  private tryReplace(text: string): boolean {
    if (!this.onReplace) return false;
    this.emitted = text;
    this.chunks.length = 0;
    if (text) this.chunks.push(text);
    this.pendingWhitespace = '';
    this.onReplace(text);
    return true;
  }

  private emit(delta: string): void {
    if (!delta) return;
    this.chunks.push(delta);
    this.onChunk(delta);
  }

  get text(): string {
    return this.chunks.join('');
  }
}

/**
 * Strips chat-template end markers (`<|im_end|>`, `<|endoftext|>`) WITHOUT trimming outer whitespace: the normalization applied to each snapshot during streaming.
 */
export function stripTemplateMarkers(text: string): string {
  if (typeof text !== 'string') return '';
  return text
    .replace(/<\|im_end\|>[\s\S]*$/, '')
    .replace(/<\|endoftext\|>[\s\S]*$/, '');
}

/**
 * FINAL-ANSWER normalization: template markers plus outer trimming. This is the exact shape `generate()` returns, so streamed and returned output match.
 */
export function stripGenerationArtifacts(text: string): string {
  return stripTemplateMarkers(text).trim();
}

function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a[i] === b[i]) i++;
  return i;
}
