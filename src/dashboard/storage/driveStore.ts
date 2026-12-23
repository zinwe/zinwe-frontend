import { useCallback, useEffect, useSyncExternalStore } from "react";
import { loadDriveStatus, type DriveStatus } from "../../lib/api/drive";

/**
 * One copy of GET /api/drive/ for the whole dashboard (the sidebar's Storage item, the Storage page, the Drive page).
 * `undefined` = not known yet (or the last load failed), `null` = this backend has no Drive routes (old server: the
 * Storage item and every connect screen stay hidden), else the DriveStatus.
 */
let current: DriveStatus | null | undefined;
let inFlight: Promise<void> | null = null;
let loadedFor: string | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

export function setDriveStatus(next: DriveStatus | null | undefined): void {
  current = next;
  emit();
}

export function refreshDriveStatus(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = loadDriveStatus()
    .then(
      (s) => setDriveStatus(s),
      () => {
        /* network or server trouble: keep what we had (unknown hides the item until the next try) */
      },
    )
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The shared DriveStatus; the shell loads it once per signed-in owner (`ownerKey`), pages just read it. */
export function useDriveStatus(ownerKey?: string | number | null): {
  status: DriveStatus | null | undefined;
  reload: () => Promise<void>;
} {
  const status = useSyncExternalStore(subscribe, () => current, () => undefined);
  useEffect(() => {
    if (ownerKey === null) return;
    if (ownerKey === undefined) {
      // A page inside the shell: the shell keys the load by owner; only fill a gap.
      if (current === undefined) void refreshDriveStatus();
      return;
    }
    const key = String(ownerKey);
    if (loadedFor === key && current !== undefined) return;
    if (loadedFor !== key) current = undefined;
    loadedFor = key;
    void refreshDriveStatus();
  }, [ownerKey]);
  const reload = useCallback(() => refreshDriveStatus(), []);
  return { status, reload };
}
