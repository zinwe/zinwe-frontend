/** Whether the Home "Help and support" sheet is open; the Home header button and the phone Create sheet both open it. */
import { useSyncExternalStore } from "react";

let open = false;
const listeners = new Set<() => void>();

function set(next: boolean): void {
  if (open === next) return;
  open = next;
  listeners.forEach((l) => l());
}

export const openHelpSheet = (): void => set(true);
export const closeHelpSheet = (): void => set(false);

export function useHelpSheetOpen(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => open,
    () => false,
  );
}
