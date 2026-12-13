/**
 * Tracks screens/modals that currently hold unsaved user form drafts
 * (e.g., Inventory Receive Goods / Multi-Item GRN or Add Inventory Batch).
 * CentralUpdateHost checks this before performing a silent auto-reload so
 * background app updates NEVER wipe active unsaved data entry.
 */

const activeDraftKeys = new Set<string>();
const listeners = new Set<() => void>();

export function setUnsavedDraftActive(key: string, active: boolean): void {
  const had = activeDraftKeys.has(key);
  if (active) {
    activeDraftKeys.add(key);
  } else {
    activeDraftKeys.delete(key);
  }
  if (had !== activeDraftKeys.has(key)) {
    listeners.forEach((fn) => {
      try {
        fn();
      } catch {
        // ignore listener errors
      }
    });
  }
}

export function hasActiveUnsavedDraft(): boolean {
  return activeDraftKeys.size > 0;
}

export function subscribeUnsavedDraftGuard(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
