/**
 * Embedding-model memory lifecycle: a ~300M model stays resident after the
 * last query (~300 MB, an invisible cost), so it is released after an
 * inactivity window — but NEVER while indexing or loading, which would
 * cancel real work. All timing is injected for testability.
 */

import { localEmbeddingEngine } from '../lib/localEmbeddings/engine.ts';

export interface EmbeddingEngineLike {
  getStatus(): string;
  unload(): Promise<void>;
}

export interface EmbeddingMemoryTimers {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface EmbeddingMemoryReleaserOptions {
  engine: EmbeddingEngineLike;
  idleMs?: number;
  timers?: EmbeddingMemoryTimers;
  onRelease?: () => void;
}

export interface EmbeddingMemoryReleaser {
  touch(): void;
  releaseNow(): Promise<boolean>;
  dispose(): void;
}

export const DEFAULT_EMBEDDING_IDLE_MS = 5 * 60 * 1000;

const browserTimers: EmbeddingMemoryTimers = {
  setTimeout: (handler, ms) => setTimeout(handler, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
};

const BUSY_STATES = new Set(['loading', 'checking', 'embedding', 'unloading']);

export function createEmbeddingMemoryReleaser(
  options: EmbeddingMemoryReleaserOptions
): EmbeddingMemoryReleaser {
  const idleMs = options.idleMs ?? DEFAULT_EMBEDDING_IDLE_MS;
  const timers = options.timers ?? browserTimers;
  let handle: unknown = null;

  const clear = () => {
    if (handle !== null) {
      timers.clearTimeout(handle);
      handle = null;
    }
  };

  const canRelease = (): boolean => {
    if (BUSY_STATES.has(options.engine.getStatus())) return false;
    // Only a loaded model consumes memory worth releasing.
    return options.engine.getStatus() === 'ready';
  };

  const releaseNow = async (): Promise<boolean> => {
    clear();
    if (!canRelease()) return false;
    try {
      await options.engine.unload();
      options.onRelease?.();
      return true;
    } catch {
      return false;
    }
  };

  const arm = () => {
    clear();
    handle = timers.setTimeout(() => {
      handle = null;
      void releaseNow();
    }, idleMs);
  };

  const touch = () => {
    // Arming while busy is a no-op: the timer restarts when work finishes.
    if (!canRelease()) {
      clear();
      return;
    }
    arm();
  };

  return { touch, releaseNow, dispose: clear };
}

/** `pagehide`: last chance to give back the ~300 MB. `releaseNow()` still refuses while loading/indexing, so an in-flight pass is never destroyed. */
export function releaseOnPageHide(releaser: EmbeddingMemoryReleaser): Promise<boolean> {
  releaser.dispose();
  return releaser.releaseNow();
}

/** Singleton on purpose: two releasers would arm two timers and release the model twice. */
export const embeddingMemoryReleaser = createEmbeddingMemoryReleaser({
  engine: localEmbeddingEngine
});
