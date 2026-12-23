import { useCallback, useEffect, useSyncExternalStore } from "react";
import { loadDriveStatus, type DriveStatus } from "../../lib/api/drive";

/**
 * One copy of GET /api/drive/ for the whole dashboard (the sidebar's Storage item, the Storage page, the Drive page).
 * `undefined` = not known yet, `null` = this backend has no Drive routes (old server: the Storage item and every
 * connect screen stay hidden), else the DriveStatus.
 *
 * A failed load is kept as `error` (pages show it with a Retry button instead of a skeleton that never ends) and is
 * tried again when the tab comes back into view. Every answer is tagged with the owner it was asked for: an answer
 * for an owner who has since signed out is dropped, so it can never show under the next owner.
 */
let current: DriveStatus | null | undefined;
let lastError: unknown;
let inFlight: { key: string | null; promise: Promise<void> } | null = null;
let loadedFor: string | null = null;
let loader: (signal?: AbortSignal) => Promise<DriveStatus | null> = loadDriveStatus;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

export function setDriveStatus(next: DriveStatus | null | undefined): void {
  current = next;
  lastError = undefined;
  emit();
}

/** The last load's failure while no newer answer came (undefined = none). */
export function driveStatusError(): unknown {
  return lastError;
}

export function currentDriveStatus(): DriveStatus | null | undefined {
  return current;
}

/** Load GET /api/drive/ again for the owner the store is keyed to. A load already running for that owner is reused. */
export function refreshDriveStatus(): Promise<void> {
  const key = loadedFor;
  if (inFlight && inFlight.key === key) return inFlight.promise;
  const promise: Promise<void> = loader()
    .then(
      (s) => {
        if (loadedFor !== key) return; // signed out / another owner since: not theirs
        current = s;
        lastError = undefined;
        emit();
      },
      (e: unknown) => {
        if (loadedFor !== key) return;
        // Keep what we had (a known status stays on screen); remember the failure for the pages and the retry.
        lastError = e ?? new Error("load failed");
        emit();
      },
    )
    .finally(() => {
      if (inFlight?.promise === promise) inFlight = null;
    });
  inFlight = { key, promise };
  return promise;
}

/**
 * Key the store to one signed-in owner (the shell calls this). A new owner starts from "unknown" and loads; the same
 * owner only reloads when nothing is known yet or the last try failed. Exported for tests.
 */
export function keyDriveStatus(ownerKey: string): Promise<void> | null {
  if (loadedFor === ownerKey && current !== undefined && lastError === undefined) return null;
  if (loadedFor !== ownerKey) {
    current = undefined;
    lastError = undefined;
    loadedFor = ownerKey;
    emit();
  }
  return refreshDriveStatus();
}

/** Tests only: swap the GET /api/drive/ call and forget everything. */
export function resetDriveStoreForTests(fn?: (signal?: AbortSignal) => Promise<DriveStatus | null>): void {
  loader = fn ?? loadDriveStatus;
  current = undefined;
  lastError = undefined;
  inFlight = null;
  loadedFor = null;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function visible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

/**
 * The shared DriveStatus; the shell loads it once per signed-in owner (`ownerKey`), pages just read it. The shell's
 * copy also retries a failed or missing load when the window gets focus or the tab is shown again.
 */
export function useDriveStatus(ownerKey?: string | number | null): {
  status: DriveStatus | null | undefined;
  error: unknown;
  reload: () => Promise<void>;
} {
  const status = useSyncExternalStore(subscribe, () => current, () => undefined);
  const error = useSyncExternalStore(subscribe, () => lastError, () => undefined);
  useEffect(() => {
    if (ownerKey === null) return;
    if (ownerKey === undefined) {
      // A page inside the shell: the shell keys the load by owner (its effect runs after this one, so on the first
      // render it loads); only fill a gap left after that, and never loop on a failure (the page shows Retry).
      if (loadedFor !== null && current === undefined && lastError === undefined && !inFlight) void refreshDriveStatus();
      return;
    }
    void keyDriveStatus(String(ownerKey));
    const again = () => {
      if (visible() && (current === undefined || lastError !== undefined)) void refreshDriveStatus();
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [ownerKey]);
  const reload = useCallback(() => refreshDriveStatus(), []);
  return { status, error, reload };
}

/**
 * Storage + Drive pages: refetch the status every `ms` while the tab is shown (and when it is shown again), so a
 * Drive that breaks while the page is open shows its banner without a reload. Replaced by the live `drive` topic
 * once web-drive-b lands it.
 */
export function useDriveStatusPoll(ms = 60_000): void {
  useEffect(() => {
    const tick = () => {
      if (visible()) void refreshDriveStatus();
    };
    const id = window.setInterval(tick, ms);
    const shown = () => {
      if (visible()) tick();
    };
    document.addEventListener("visibilitychange", shown);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [ms]);
}
