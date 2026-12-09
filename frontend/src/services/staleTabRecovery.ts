import type { StorageState, StorageStatusReport } from '../platform/platformAdapter.ts';

/** Pure decisions behind the stale-tab banner and navigation retry in `App.tsx` (the component owns subscription, refresh and download). */

/**
 * Is this failure a multi-tab staleness rejection? Tolerant on purpose: the
 * same conflict surfaces as `DatabaseInitializationError` with
 * `failure.code === 'stale-other-tab'`, as `StaleWriteError`, or as a plain
 * object carrying `code`/`name`/`message` after a serialization boundary.
 * Anything else must NOT trigger a refresh-and-retry.
 */
export function isStaleError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as {
    code?: unknown;
    name?: unknown;
    message?: unknown;
    failure?: { code?: unknown };
  };
  if (candidate.code === 'stale-other-tab') return true;
  if (candidate.failure?.code === 'stale-other-tab') return true;
  if (candidate.name === 'StaleWriteError') return true;
  // The translated message alone cannot prove staleness for a
  // `DatabaseInitializationError`: only its classified `failure.code`
  // above does. The message check below only covers unclassified shapes
  // that still carry the stale marker in their text.
  const message = typeof candidate.message === 'string' ? candidate.message.toLowerCase() : '';
  return (
    message.includes('stale-other-tab') ||
    message.includes('stale') ||
    message.includes('otra pesta')
  );
}

export function shouldShowStaleBanner(
  report: Pick<StorageStatusReport, 'state'>,
  dismissed: boolean
): boolean {
  return report.state === 'stale-other-tab' && !dismissed;
}

/** A dismissal is forgotten as soon as the tab leaves the stale state: the next stale episode is a NEW episode and the banner must reappear. */
export function shouldResetStaleDismissal(state: StorageState): boolean {
  return state !== 'stale-other-tab';
}

/**
 * Runs a navigation read, refreshing once and retrying ONCE on staleness.
 * Any other failure (or a failed retry) propagates untouched: a retry loop
 * would re-enter the stale state forever while the other tab keeps writing.
 */
export async function runWithStaleRetry<T>(
  operation: () => Promise<T>,
  refresh: () => Promise<void>
): Promise<T> {
  try {
    return await operation();
  } catch (err) {
    if (!isStaleError(err)) throw err;
    await refresh();
    return await operation();
  }
}
