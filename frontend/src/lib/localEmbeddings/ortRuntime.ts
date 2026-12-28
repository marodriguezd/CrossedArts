/**
 * ONNX Runtime hosting contract. `@huggingface/transformers` defaults to pointing ONNX Runtime's WASM artifacts at a public CDN, which breaks the project's zero-web-access invariant (and fails outright offline): the artifacts are hosted locally under `ort/`.
 */

export const ORT_RUNTIME_DIRECTORY = 'ort';

export const ORT_RUNTIME_FILES = [
  'ort-wasm-simd-threaded.asyncify.wasm',
  'ort-wasm-simd-threaded.wasm'
] as const;

/**
 * JS glue modules emitted next to the WASM binaries. A `wasmPaths` DIRECTORY makes ONNX Runtime `import()` the glue from that directory at runtime; the `.wasm` alone is not enough.
 */
export const ORT_RUNTIME_GLUE_FILES = [
  'ort-wasm-simd-threaded.asyncify.mjs',
  'ort-wasm-simd-threaded.mjs'
] as const;

/**
 * Structural view of the Transformers.js `env` object. `wasm` stays `unknown` on purpose: the library declares its own `WebAssemblyFlags` type (no index signature), so a stricter local interface would reject the very object it must accept.
 */
export interface OnnxWasmEnvTarget {
  backends?: {
    onnx?: {
      wasm?: unknown;
    };
  };
}

interface OnnxWasmFlags {
  wasmPaths?: unknown;
  numThreads?: number;
  proxy?: boolean;
}

export interface OnnxRuntimeConfig {
  baseUri?: string;
  wasmPaths?: string;
  crossOriginIsolated?: boolean;
  numThreads?: number;
  /**
   * Runs the WASM backend inside ONNX Runtime's own worker (`wasm.proxy`): each forward pass happens in a separate realm, so indexing no longer competes with rendering and the main thread stays free during embedding.
   */
  proxy?: boolean;
}

export function resolveOrtRuntimeBase(baseUri?: string | null): string {
  const base = baseUri && baseUri.length > 0 ? baseUri : 'http://localhost/';
  return new URL(`${ORT_RUNTIME_DIRECTORY}/`, base).href;
}

/**
 * Threads ONNX Runtime may spawn. Multi-threaded WASM needs `SharedArrayBuffer`, which requires `crossOriginIsolated === true` (COOP/COEP headers); GitHub Pages serves without them, so the honest setting there is a single thread.
 */
export function resolveOrtThreadCount(
  crossOriginIsolated: boolean | undefined,
  hardwareConcurrency: number | undefined
): number {
  if (!crossOriginIsolated) return 1;
  const cores = typeof hardwareConcurrency === 'number' && hardwareConcurrency > 0 ? hardwareConcurrency : 2;
  return Math.max(1, Math.min(4, cores));
}

/**
 * Points `env.backends.onnx.wasm` at the locally hosted artifacts and bounds its thread count. Returns the applied `wasmPaths` (`null` when the env has no ONNX backend). Must run AFTER importing the library.
 */
export function configureOnnxRuntimeWasm(
  env: OnnxWasmEnvTarget,
  config: OnnxRuntimeConfig = {}
): string | null {
  const wasm = env?.backends?.onnx?.wasm as OnnxWasmFlags | undefined;
  if (!wasm) return null;

  const paths = config.wasmPaths ?? resolveOrtRuntimeBase(config.baseUri);
  wasm.wasmPaths = paths;
  wasm.numThreads =
    config.numThreads ??
    resolveOrtThreadCount(
      config.crossOriginIsolated ?? (globalThis as any)?.crossOriginIsolated,
      typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined
    );
  // Set explicitly (never left to a previous realm's value) so the main thread
  // and the proxy worker cannot disagree about who runs the inference.
  wasm.proxy = config.proxy === true;
  return paths;
}
