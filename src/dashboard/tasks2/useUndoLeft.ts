import { useEffect, useState } from "react";
import { undoLeftMs, type TTask } from "./engine";

/**
 * Milliseconds of undo left on this task (v1.6 TASK-03), refreshed once a second while one is open: the list's own
 * 30 s tick is too coarse for "Undo 4:12". 0 once it locks, so the button goes away by itself.
 */
export function useUndoLeft(t: Pick<TTask, "myUndo">): number {
  const [, setTick] = useState(0);
  const open = t.myUndo !== null;
  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [open, t.myUndo]);
  return undoLeftMs(t);
}
