/** Dimensión efectiva (MRL) de los vectores de prueba y un vector determinista por semilla. */
export const EMBEDDING_DIMENSIONS = 256;

export function embeddingVector(seed: number): number[] {
  return Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => Number(((seed + i) / 1000).toFixed(6)));
}
