import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';
import type { DbInitFailure, DbInitFailureCode } from './platformAdapter.ts';

// Helpers compartidos por los adapters de plataforma y el puente SQLite:
// una sola copia de la superficie de error de inicialización y de las
// utilidades de bytes/rutas que cada adapter repetía.

export function initFailureMessages(lang: LanguageCode): Record<DbInitFailureCode, { message: string; retryable: boolean }> {
  const tr = (key: string): string => translateKey(lang, key);
  return {
    'wasm-unavailable': { message: tr('db.wasmFail'), retryable: true },
    'storage-unavailable': { message: tr('db.storageBlocked'), retryable: true },
    'corrupt-storage': { message: tr('db.unsafeOpen'), retryable: false },
    'schema-invalid': { message: tr('db.badSchema'), retryable: false },
    'stale-other-tab': { message: tr('db.tabUpdated'), retryable: true },
    'hub-pairing': { message: tr('db.initFail'), retryable: true },
    unknown: { message: tr('db.initFail'), retryable: true }
  };
}

/** Mensaje legible de un error capturado: `message` si es un Error; si no, el
 * fallback dado o `String(err)` por defecto. Una sola copia de la forma que
 * adapters, puente y servicios repetían a mano. */
export function errorMessage(err: unknown, fallback: string = String(err)): string {
  return err instanceof Error ? err.message : fallback;
}

export function classifyInitError(err: unknown, lang: LanguageCode): DbInitFailure {
  const detail = errorMessage(err);
  const lower = detail.toLowerCase();
  let code: DbInitFailureCode = 'unknown';
  if (lower.includes('wasm') || lower.includes('fetch') || lower.includes('network') || lower.includes('locatefile')) {
    code = 'wasm-unavailable';
  } else if (lower.includes('indexeddb') || lower.includes('idb') || lower.includes('transaction blocked')) {
    code = 'storage-unavailable';
  } else if (
    lower.includes('schema') ||
    lower.includes('no such column') ||
    lower.includes('no such table') ||
    lower.includes('syntax error') ||
    lower.includes('table ')
  ) {
    code = 'schema-invalid';
  } else if (
    lower.includes('sqlite') ||
    lower.includes('corrupt') ||
    lower.includes('malformed') ||
    lower.includes('not a database') ||
    lower.includes('integrity') ||
    lower.includes('quick_check')
  ) {
    code = 'corrupt-storage';
  }
  return { ...initFailureMessages(lang)[code], code, detail };
}

// Por bloques: btoa sobre la cadena entera desbordaba la pila con bases de varios MB.
export function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(dataB64: string): Uint8Array {
  const binary = atob(dataB64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function joinMountedPath(mountedPath: string, relativePath: string): string {
  const base = mountedPath.replace(/\/+$/, '');
  const rel = relativePath.replace(/^\/+/, '');
  return `${base}/${rel}`;
}

// Rechaza segmentos .. antes de que el plugin los vea: nunca escapar de la carpeta montada.
export function isSafeRelativePath(relativePath: string): boolean {
  const segments = relativePath.split('/').filter((s) => s.length > 0 && s !== '.');
  return segments.length > 0 && !segments.some((s) => s === '..');
}
