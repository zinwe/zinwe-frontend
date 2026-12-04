import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import type { Say } from "./parts";

export const UNDO_TOAST_MS = 3000;

/** The toast at the bottom (3 s with Undo, 4.5 s without: v1.6 TASK-03). */
export function useToast(): { say: Say; node: ReactElement | null } {
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const say: Say = useCallback((text, undo) => {
    window.clearTimeout(timer.current);
    setToast({ text, undo });
    timer.current = window.setTimeout(() => setToast(null), undo ? UNDO_TOAST_MS : 4500);
  }, []);
  const node = toast ? (
    <div className="tv tv-toast" role="status" aria-live="polite">
      <span>{toast.text}</span>
      {toast.undo ? (
        <i className="tv-toast__dot" aria-hidden="true">
          ·
        </i>
      ) : null}
      {toast.undo ? (
        <button
          type="button"
          onClick={() => {
            toast.undo?.();
            window.clearTimeout(timer.current);
            setToast(null);
          }}
        >
          Undo
        </button>
      ) : null}
    </div>
  ) : null;
  return { say, node };
}

