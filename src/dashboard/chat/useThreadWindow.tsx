import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { anchoredTop, windowStart, WINDOW_LINES } from "./classify";

/** The nearest ancestor that scrolls (the thread box), or null. */
function scroller(from: HTMLElement | null): HTMLElement | null {
  for (let el = from?.parentElement ?? null; el; el = el.parentElement) {
    const oy = getComputedStyle(el).overflowY;
    if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight) return el;
  }
  return null;
}

/**
 * Long threads (L31): draw the newest WINDOW_LINES lines; "Show earlier messages" adds one more page at the top and
 * keeps the line you were reading where it was (no scroll anchoring in Safari, so the height gained is added back).
 */
export function useThreadWindow(total: number): { start: number; more: ReactElement | null } {
  const [extra, setExtra] = useState(0);
  const anchor = useRef<{ el: HTMLElement; top: number; height: number } | null>(null);
  const start = windowStart(total, extra);

  useLayoutEffect(() => {
    const a = anchor.current;
    if (!a) return;
    anchor.current = null;
    a.el.scrollTop = anchoredTop(a.top, a.height, a.el.scrollHeight);
  }, [extra]);

  const more =
    start > 0 ? (
      <div className="z7-earlier">
        <button
          type="button"
          className="z7-act"
          onClick={(e) => {
            const el = scroller(e.currentTarget);
            anchor.current = el ? { el, top: el.scrollTop, height: el.scrollHeight } : null;
            setExtra((n) => n + 1);
          }}
        >
          Show earlier messages ({Math.min(start, WINDOW_LINES)} more)
        </button>
      </div>
    ) : null;
  return { start, more };
}
