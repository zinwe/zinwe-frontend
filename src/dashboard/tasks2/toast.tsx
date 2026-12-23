import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import type { Say } from "./parts";
import { toastPlan } from "./sheetModel";

/**
 * The toast at the bottom: 4.5 s, 5 s with an Undo. A Day board action (`opts.day`) and a v1.6 server undo of an
 * owner action (`opts.undoAction`) get the 3 s "Approved · Undo" form (DECISIONS D1, L2, L77 F4/F5 (2)); see
 * sheetModel.toastPlan, which also puts the " ·" before the Undo button.
 * `inline`: the same toast drawn in place (not fixed to the page bottom), for a docked chat window, so its Undo sits in
 * the window it belongs to and never under another window or the page's own toast (D1 "same on every screen").
 */
export function useToast({ inline = false }: { inline?: boolean } = {}): { say: Say; node: ReactElement | null } {
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const say: Say = useCallback((text, undo, opts) => {
    window.clearTimeout(timer.current);
    const plan = toastPlan(text, !!undo, opts);
    setToast({ text: plan.text, undo });
    timer.current = window.setTimeout(() => setToast(null), plan.ms);
  }, []);
  const node = toast ? (
    <div className={inline ? "tv tv-toast tv-toast--in" : "tv tv-toast"} role="status" aria-live="polite">
      <span>{toast.text}</span>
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
