import { useEffect, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { bringFront, closeWin, setWinMin, useDock, useViewportWidth } from "../float/dock";
import { kept as keptOf, shown as shownOf } from "../float/dockModel";
import { ChatWindow } from "../float/ChatWindow";
import { dockLabel } from "../float/dockLabel";
import { useFloatSlot } from "../float/slots";
import "../../styles/dash13/float.css";

/**
 * The docked chats (board DashHome "3 chats docked"): people and groups side by side, up to 3 (2 from 761 to 1179 px;
 * on a phone the newest as a bottom sheet, with a chip for each other open chat). Windows stay across pages: on the
 * Chat page the dock is hidden (the page shows the same conversations) and not cleared, so drafts come back. A window
 * that is open but not shown stays mounted, hidden, so its draft survives a resize or a chip swap.
 */
export function ChatBubble({ hidden = false }: { hidden?: boolean }): ReactElement | null {
  const slot = useFloatSlot("dock");
  const wins = useDock();
  const width = useViewportWidth();

  // The dock element itself hides on the Chat page (windows stay mounted, so drafts come back).
  useEffect(() => {
    if (!slot) return;
    const el = slot;
    // oxlint-disable-next-line react/immutability -- the dock slot is a plain DOM element, not hook state
    el.style.display = hidden ? "none" : "";
    return () => {
      el.style.display = "";
    };
  }, [slot, hidden]);

  if (!slot || wins.length === 0) return null;
  const visible = new Set(shownOf(wins, width).map((w) => w.key));
  const chips = width <= 760 ? keptOf(wins, width) : [];
  return createPortal(
    <>
      {chips.length ? (
        <div className="zf-chips" role="group" aria-label="Other open chats">
          {chips.map((w) => (
            <button key={w.key} type="button" className="zf-chip" onClick={() => bringFront(w.key)}>
              {dockLabel(w.target)}
            </button>
          ))}
        </div>
      ) : null}
      {wins.map((w) => (
        <ChatWindow
          key={w.key}
          win={w}
          off={!visible.has(w.key)}
          paused={hidden}
          onToggle={() => setWinMin(w.key, !w.min)}
          onClose={() => closeWin(w.key)}
        />
      ))}
    </>,
    slot,
  );
}

export default ChatBubble;
