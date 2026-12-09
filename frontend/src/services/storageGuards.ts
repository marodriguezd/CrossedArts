/**
 * Storage-capacity guards: the browser can evict origin data under pressure
 * unless storage is persistent, and a restore can double the stored bytes.
 */

export interface StorageEstimateLike {
  usage?: number;
  quota?: number;
}

export interface ImportCapacityAssessment {
  sufficient: boolean;
  availableBytes: number;
  requiredBytes: number;
  unknown: boolean;
}

/** Headroom: a restore keeps the imported bytes, the SQLite snapshot and the exported copy alive at once, so requiring exactly `file.size` would under-report. */
export const IMPORT_HEADROOM_FACTOR = 1.5;

/** Unknown quota = "cannot prove it does not fit": proceed and let the storage layer surface a real failure instead of blocking a valid import. */
export function assessImportCapacity(
  fileSize: number,
  estimate: StorageEstimateLike | null | undefined,
  headroomFactor: number = IMPORT_HEADROOM_FACTOR
): ImportCapacityAssessment {
  const quota = typeof estimate?.quota === 'number' && Number.isFinite(estimate.quota) ? estimate.quota : undefined;
  const usage = typeof estimate?.usage === 'number' && Number.isFinite(estimate.usage) ? estimate.usage : 0;

  if (quota === undefined) {
    return { sufficient: true, availableBytes: 0, requiredBytes: 0, unknown: true };
  }
  if (!Number.isFinite(fileSize) || fileSize <= 0) {
    return { sufficient: true, availableBytes: Math.max(0, quota - usage), requiredBytes: 0, unknown: false };
  }

  const requiredBytes = Math.ceil(fileSize * headroomFactor);
  const availableBytes = Math.max(0, quota - usage);
  return { sufficient: requiredBytes <= availableBytes, availableBytes, requiredBytes, unknown: false };
}

export function formatBytes(bytes: number | undefined | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const decimals = value >= 100 || unit === 0 ? 0 : 1;
  return `${value.toFixed(decimals).replace('.', ',')} ${units[unit]}`;
}
