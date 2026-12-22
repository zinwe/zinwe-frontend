/**
 * CHAT-04 (F7; boards DashChat "Voice: recording", DashPhoneChat hold / slide; DECISIONS L34, L35):
 * - desktop: click the mic; the message box becomes the recording bar — Cancel (bin) · red dot + time · live orange
 *   bars · "Recording. Send it when you are done, or cancel." · orange Send;
 * - phone: hold the mic to record, release to send, slide left to cancel ("‹ Slide to cancel" → red bin and
 *   "Release to cancel"); a tap shorter than 0.7 s sends nothing.
 * At 2 minutes recording stops by itself and the bar waits for Send or Cancel.
 *
 * `useVoiceNote` holds the recorder and the hold gesture; the composer shows `mic` next to Send and, while
 * recording, `bar` instead of the message box. `onSend` gets the finished recording.
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { CANCEL_SLIDE_PX, VOICE_COPY, releaseOutcome, slideProgress } from "../../lib/voiceNote";
import { useVoiceRecorder, voiceSupported } from "./useVoiceRecorder";
import { MicIcon, VoiceBar } from "./VoiceBar";
import type { Recording } from "./voiceSend";

interface Hold {
  x: number;
  lastX: number;
  t: number;
  released: boolean;
}

export function useVoiceNote({
  phone,
  enabled,
  onSend,
  onError,
  micClass = "cicon vr-micbtn",
}: {
  phone: boolean;
  enabled: boolean;
  onSend: (rec: Recording) => Promise<void>;
  onError: (text: string) => void;
  micClass?: string;
}): { mic: ReactElement | null; bar: ReactElement | null; busy: boolean } {
  const rec = useVoiceRecorder();
  const [sending, setSending] = useState(false);
  const [holding, setHolding] = useState(false);
  const [slide, setSlide] = useState(0);
  const [armed, setArmed] = useState(false);
  const hold = useRef<Hold | null>(null);

  useEffect(() => {
    if (rec.error) {
      onError(rec.error);
      rec.clearError();
    }
  }, [rec, onError]);

  const send = useCallback(async () => {
    const out = await rec.finish();
    if (!out) return;
    setSending(true);
    try {
      await onSend(out);
    } finally {
      setSending(false);
    }
  }, [rec, onSend]);

  const endHold = useCallback(
    (x: number) => {
      const h = hold.current;
      if (!h) return;
      h.lastX = x;
      h.released = true;
      if (rec.status === "starting") return; // start() finishes it
      hold.current = null;
      setHolding(false);
      setSlide(0);
      setArmed(false);
      const outcome = releaseOutcome(Date.now() - h.t, h.x, x);
      if (outcome === "send" && rec.status !== "idle") void send();
      else {
        rec.cancel();
        if (outcome === "short") onError(VOICE_COPY.tooShort);
      }
    },
    [rec, send, onError],
  );

  // Phone hold: follow the finger on the whole window (the mic button is replaced by the bar while recording).
  useEffect(() => {
    if (!holding) return;
    const move = (e: PointerEvent) => {
      const h = hold.current;
      if (!h) return;
      h.lastX = e.clientX;
      setSlide(slideProgress(h.x, e.clientX));
      setArmed(h.x - e.clientX >= CANCEL_SLIDE_PX);
    };
    const up = (e: PointerEvent) => endHold(e.clientX);
    const cancel = () => {
      const h = hold.current;
      if (h) endHold(h.x - CANCEL_SLIDE_PX * 2);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
  }, [holding, endHold]);

  const startHold = async (x: number) => {
    hold.current = { x, lastX: x, t: Date.now(), released: false };
    setHolding(true);
    const ok = await rec.start();
    const h = hold.current;
    if (!ok) {
      hold.current = null;
      setHolding(false);
      return;
    }
    if (h?.released) {
      // Let go while the browser was still opening the mic (first time: the permission ask). Nothing to send.
      hold.current = null;
      setHolding(false);
      rec.cancel();
    }
  };

  const active = rec.status !== "idle";
  const supported = voiceSupported();
  const mic =
    enabled && !active && supported ? (
      phone ? (
        <button
          type="button"
          className={micClass}
          aria-label="Hold to record a voice note"
          title="Hold to record"
          disabled={sending}
          onPointerDown={(e) => {
            e.preventDefault();
            void startHold(e.clientX);
          }}
          onContextMenu={(e) => e.preventDefault()}
          onClick={(e) => e.preventDefault()}
        >
          <MicIcon size={16} />
        </button>
      ) : (
        <button type="button" className={micClass} aria-label="Record a voice note" title="Record a voice note" disabled={sending} onClick={() => void rec.start()}>
          <MicIcon />
        </button>
      )
    ) : null;

  const bar = active || sending ? (
    <VoiceBar rec={rec} phone={phone && holding} slide={slide} armed={armed} sending={sending} onCancel={rec.cancel} onSend={() => void send()} />
  ) : null;

  return { mic, bar, busy: active || sending };
}
