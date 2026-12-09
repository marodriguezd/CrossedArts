import { sha256BytesHex } from '../sha256.ts';

export { sha256BytesHex as sha256BinaryPure } from '../sha256.ts';

/**
 * SHA-256 fingerprinting utilities for local files and binary data. Uses the native Web Cryptography API (`crypto.subtle.digest('SHA-256')`) when available in the browser or Node, and the pure FIPS 180-4 implementation otherwise: both paths yield the identical digest.
 */


/**
 * Non-cryptographic FNV-1a hash for fast compatibility uses. It is NOT a SHA-256 digest and must never be used as cryptographic integrity proof.
 */
export function computeNonCryptographicFallbackHash(bytes: Uint8Array): string {
  let hash1 = 0x811c9dc5;
  let hash2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    hash1 ^= byte;
    hash1 = Math.imul(hash1, 0x01000193);
    hash2 ^= (byte + i);
    hash2 = Math.imul(hash2, 0x01000193);
  }
  const p1 = (hash1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (hash2 >>> 0).toString(16).padStart(8, '0');
  return (p1 + p2).repeat(4).slice(0, 64);
}

export async function computeBinarySha256(data: ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);

  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    try {
      const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    } catch {
      // If WebCrypto fails (e.g. misaligned buffer or restricted context), fall back to the pure engine
    }
  }

  return sha256BytesHex(bytes);
}

export interface ReadableSource {
  arrayBuffer: () => Promise<ArrayBuffer>;
  bufferedBytes?: ArrayBuffer;
  cachedFingerprint?: string;
}

/**
 * Reads a source's bytes at most once. The service, the duplicate check and the parser all need the same bytes; re-reading a 100 MB PDF for each step was pure waste. The buffer is memoized on the source object.
 */
export async function readSourceBytes(source: ReadableSource): Promise<ArrayBuffer> {
  if (source.bufferedBytes) return source.bufferedBytes;
  const buffer = await source.arrayBuffer();
  try {
    source.bufferedBytes = buffer;
  } catch {
    /* frozen source: correctness is unaffected, only the memo is lost */
  }
  return buffer;
}

export async function resolveSourceFingerprint(source: ReadableSource): Promise<string> {
  if (typeof source.cachedFingerprint === 'string' && source.cachedFingerprint) return source.cachedFingerprint;
  const hash = await computeBinarySha256(await readSourceBytes(source));
  try {
    source.cachedFingerprint = hash;
  } catch {
  }
  return hash;
}

