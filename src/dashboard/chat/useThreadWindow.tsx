import { useState, type ReactElement } from "react";
import { windowStart, WINDOW_LINES } from "./classify";

/** Long threads (L31): draw the newest WINDOW_LINES lines; "Show earlier messages" adds one more page at the top. */
export function useThreadWindow(total: number): { start: number; more: ReactElement | null } {
  const [extra, setExtra] = useState(0);
  const start = windowStart(total, extra);
  const more =
    start > 0 ? (
      <div className="z7-earlier">
        <button type="button" className="z7-act" onClick={() => setExtra((n) => n + 1)}>
          Show earlier messages ({Math.min(start, WINDOW_LINES)} more)
        </button>
      </div>
    ) : null;
  return { start, more };
}
