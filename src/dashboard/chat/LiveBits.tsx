import type { ReactElement } from "react";
import { useReconnecting, useTypingLine } from "../live/hub";

/**
 * CHAT-02 (boards DashChat `.z7-typing`, DashPhoneChat): "Priya is typing…" under the thread, three dots and a polite
 * live region. Renders nothing when nobody is typing (so it takes no room, and a screen reader hears only changes).
 */
export function TypingLine({ room }: { room: string | null }): ReactElement | null {
  const text = useTypingLine(room);
  if (!text) return null;
  return (
    <div className="z7-typing" aria-live="polite">
      <span className="z7-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      {text}
    </div>
  );
}

/**
 * The "Reconnecting…" bar (board DashChat `.z7-conn`): the live channel worked and is down past the grace. The thread
 * keeps working, polls are back at today's rate.
 */
export function ReconnectingBar(): ReactElement | null {
  const down = useReconnecting();
  if (!down) return null;
  return (
    <div className="z7-conn" role="status">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 9a14 14 0 0 1 18 0M6 12.5a9.5 9.5 0 0 1 12 0M9 16a5 5 0 0 1 6 0M12 19.5h.01" />
      </svg>
      <span>
        <b>Reconnecting…</b> You can keep working. New messages show as soon as the connection is back.
      </span>
    </div>
  );
}
