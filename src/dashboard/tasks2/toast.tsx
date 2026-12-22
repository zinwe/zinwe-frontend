import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import type { Say } from "./parts";
import { toastPlan } from "./sheetModel";

/**
 * The toast at the bottom: 4.5 s, 5 s with an Undo. Only a Day board action (`opts.day`) gets the 3 s
 * "Approved · Undo" form (DECISIONS D1, L77 F4/F5 (2)); see sheetModel.toastPlan.
 */
export function useToast(): { say: Say; node: ReactElement | null } {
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
    <div className="tv tv-toast" role="status" aria-live="polite">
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
