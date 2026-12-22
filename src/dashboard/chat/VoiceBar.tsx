/** CHAT-04 (F7): the recording bar and the mic icon (see useVoiceNote.tsx for the behaviour). */
import type { ReactElement } from "react";
import { VOICE_COPY, clockText, liveBars } from "../../lib/voiceNote";
import type { VoiceRecorder } from "./useVoiceRecorder";
import "../../styles/dash13/voice.css";

export const MicIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </svg>
);

export const BinIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
  </svg>
);

export function VoiceBar({
  rec,
  phone,
  slide,
  armed,
  sending,
  onCancel,
  onSend,
}: {
  rec: VoiceRecorder;
  phone: boolean;
  slide: number;
  armed: boolean;
  sending: boolean;
  onCancel: () => void;
  onSend: () => void;
}): ReactElement {
  const bars = liveBars(rec.levels, phone ? 28 : 56);
  const capped = rec.status === "capped";
  if (phone) {
    return (
      <div className={`vr vr--phone${armed ? " armed" : ""}`} role="status" aria-live="polite">
        <span className="vr-bin" aria-hidden="true">
          <BinIcon />
        </span>
        <span className="vr-dot" aria-hidden="true" />
        <span className="vr-time">{clockText(rec.ms / 1000)}</span>
        <span className="vr-slide" style={{ opacity: armed ? 1 : 1 - slide * 0.6 }}>
          {armed ? VOICE_COPY.releaseCancel : capped ? VOICE_COPY.capped : VOICE_COPY.slide}
        </span>
        <span className="vr-mic on" aria-hidden="true">
          <MicIcon size={20} />
        </span>
      </div>
    );
  }
  return (
    <div className="vr" role="group" aria-label="Recording a voice note">
      <button type="button" className="vr-cancel" onClick={onCancel} disabled={sending}>
        <BinIcon />
        Cancel
      </button>
      <span className="vr-dot" aria-hidden="true" />
      <span className="vr-time" aria-live="off">
        {clockText(rec.ms / 1000)}
      </span>
      <span className="vr-mid">
        <span className="vr-bars" aria-hidden="true">
          {bars.map((h, i) => (
            <i key={i} style={{ height: `${Math.round(h * 100)}%` }} className={h <= 0.08 ? "q" : undefined} />
          ))}
        </span>
        <span className="vr-hint" role="status">
          {capped ? VOICE_COPY.capped : sending ? "Sending…" : VOICE_COPY.recording}
        </span>
      </span>
      <button type="button" className="csend vr-send" aria-label="Send voice note" onClick={onSend} disabled={sending || rec.status === "starting"}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 12h13M13 6l6 6-6 6" />
        </svg>
      </button>
    </div>
  );
}

