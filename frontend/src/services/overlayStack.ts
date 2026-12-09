/**
 * Shared registry of open overlays, in opening order.
 *
 * Why: each overlay used to listen for Escape on `window` on its own, so one
 * Escape closed ALL open overlays at once (`preventDefault` does not stop
 * other listeners, and invocation order is registration order, not stacking).
 * That could destroy visible work (e.g. the AI drawer's conversation).
 * Rule: only the TOP overlay in this registry answers Escape. It is a module,
 * not React state: overlays need an immediate, deterministic answer.
 */

export type OverlayId =
  | 'command-palette'
  | 'ai-drawer'
  | 'confirm-dialog'
  | 'library-dialogs'
  | 'graph-connection-dialog'
  | 'flashcard-modal'
  | 'occlusion-editor';

/** One ENTRY per open instance, not per type: two dialogs of the same type can nest, and the just-opened one is on top even if its type was already stacked. */
const stack: OverlayId[] = [];

export function pushOverlay(id: OverlayId): void {
  stack.push(id);
}

/** Removes the MOST RECENT instance of that type: with nested ones, the lower ones stay alive. */
export function removeOverlay(id: OverlayId): void {
  const index = stack.lastIndexOf(id);
  if (index >= 0) stack.splice(index, 1);
}

export function isTopOverlay(id: OverlayId): boolean {
  return stack.length > 0 && stack[stack.length - 1] === id;
}

export function getOverlayStack(): OverlayId[] {
  return [...stack];
}

export function resetOverlayStack(): void {
  stack.length = 0;
}
