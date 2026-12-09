import type { StorageState, StorageStatusReport } from '../platform/platformAdapter.ts';

/**
 * Multi-tab staleness recovery: the pure, testable decisions behind the
 * stale-tab banner and the navigation retry in `App.tsx`.
 *
 * Nothing here touches the DOM or the database: the component owns the
 * subscription, the refresh and the download, and these functions only decide
 * *when* each of those runs. That keeps the rules unit-testable in Node
 * without rendering the app.
 */

/**
 * Is this failure a multi-tab staleness rejection?
 *
 * Tolerant on purpose: the same conflict surfaces in several shapes —
 * `DatabaseInitializationError` with `failure.code === 'stale-other-tab'`
 * (thrown by `getDatabase()`), `StaleWriteError` (thrown by `persist()`),
 * or a plain object carrying `code` / `name` / `message` after crossing a
 * serialization boundary. Anything else is a different failure and must
 * NOT trigger a refresh-and-retry.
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

/** Should the global stale-tab banner be visible right now? */
export function shouldShowStaleBanner(
  report: Pick<StorageStatusReport, 'state'>,
  dismissed: boolean
): boolean {
  return report.state === 'stale-other-tab' && !dismissed;
}

/**
 * Should a previous dismissal be forgotten? Yes as soon as the tab leaves
 * the stale state: the next stale episode is a NEW episode and the banner
 * must reappear even if the user dismissed the previous one.
 */
export function shouldResetStaleDismissal(state: StorageState): boolean {
  return state !== 'stale-other-tab';
}

/**
 * Runs a navigation read, refreshing once and retrying once on staleness.
 *
 * - First attempt fails with a stale error: `refresh()` runs (the caller
 *   does `ensureFresh()` + `refreshData()` there) and the operation is
 *   retried exactly once.
 * - The retry fails, or the first failure is any other error: the error
 *   propagates untouched so the caller can show its notice. No silent
 *   swallowing, no second retry (a loop here would re-enter the stale
 *   state forever while the other tab keeps writing).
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
