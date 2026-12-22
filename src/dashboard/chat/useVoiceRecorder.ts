/**
 * CHAT-04 (F7): the microphone. getUserMedia + MediaRecorder (Opus in WebM where the browser can, L34) and an
 * AnalyserNode for the live bars. Stops by itself at 2 minutes (the bar then says so and waits for Send or Cancel).
 * Every track is stopped when recording ends or the component goes away, so the browser's mic light goes off.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { VOICE_MAX_S, levelOf, micErrorText, pickRecordType } from "../../lib/voiceNote";
import type { Recording } from "./voiceSend";

export type RecStatus = "idle" | "starting" | "recording" | "capped";

export interface VoiceRecorder {
  status: RecStatus;
  ms: number;
  levels: number[];
  error: string;
  start: () => Promise<boolean>;
  /** Stop and hand over the sound (null when nothing was recorded). */
  finish: () => Promise<Recording | null>;
  cancel: () => void;
  clearError: () => void;
}

export function voiceSupported(): boolean {
  return typeof window !== "undefined" && typeof window.MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}

export function useVoiceRecorder(): VoiceRecorder {
  const [status, setStatus] = useState<RecStatus>("idle");
  const [ms, setMs] = useState(0);
  const [levels, setLevels] = useState<number[]>([]);
  const [error, setError] = useState("");
  const rec = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const startedAt = useRef(0);
  const stoppedMs = useRef(0);
  const ctx = useRef<AudioContext | null>(null);
  const timer = useRef<number | null>(null);
  const type = useRef("");
  // Set when the component goes away: a mic that opens after that (permission prompt still up) is closed at once.
  const disposed = useRef(false);

  const release = useCallback(() => {
    if (timer.current !== null) window.clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    void ctx.current?.close().catch(() => undefined);
    ctx.current = null;
  }, []);

  useEffect(() => {
    disposed.current = false;
    return () => {
      disposed.current = true;
      try {
        if (rec.current && rec.current.state !== "inactive") rec.current.stop();
      } catch {
        // Already stopped.
      }
      release();
    };
  }, [release]);

  const stopRecorder = useCallback(
    () =>
      new Promise<void>((resolve) => {
        const r = rec.current;
        if (!r || r.state === "inactive") {
          resolve();
          return;
        }
        r.addEventListener("stop", () => resolve(), { once: true });
        try {
          r.stop();
        } catch {
          resolve();
        }
      }),
    [],
  );

  const start = useCallback(async () => {
    setError("");
    if (!voiceSupported()) {
      setError(micErrorText("unsupported"));
      return false;
    }
    setStatus("starting");
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (disposed.current) {
        // The composer closed while the browser was asking (chat switched): never start, turn the mic light off.
        s.getTracks().forEach((t) => t.stop());
        return false;
      }
      stream.current = s;
      const picked = pickRecordType((t) => MediaRecorder.isTypeSupported(t));
      const r = picked ? new MediaRecorder(s, { mimeType: picked, audioBitsPerSecond: 32_000 }) : new MediaRecorder(s);
      type.current = r.mimeType || picked || "audio/webm";
      chunks.current = [];
      r.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.current.push(e.data);
      };
      rec.current = r;
      try {
        const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (Ctx) {
          const ac = new Ctx();
          // Created after the mic prompt, so the click's user gesture may be spent: wake it, or the bars stay flat.
          void ac.resume().catch(() => undefined);
          const an = ac.createAnalyser();
          an.fftSize = 512;
          ac.createMediaStreamSource(s).connect(an);
          ctx.current = ac;
          const frame = new Uint8Array(an.fftSize);
          const sample = () => {
            an.getByteTimeDomainData(frame);
            return levelOf(frame);
          };
          timer.current = window.setInterval(() => {
            const now = Date.now() - startedAt.current;
            setMs(now);
            setLevels((l) => [...l.slice(-95), sample()]);
            if (now >= VOICE_MAX_S * 1000) {
              stoppedMs.current = VOICE_MAX_S * 1000;
              void stopRecorder().then(() => {
                release();
                setStatus("capped");
              });
            }
          }, 100);
        }
      } catch {
        // No bars: the recording still works.
      }
      if (timer.current === null) {
        timer.current = window.setInterval(() => {
          const now = Date.now() - startedAt.current;
          setMs(now);
          if (now >= VOICE_MAX_S * 1000) {
            stoppedMs.current = VOICE_MAX_S * 1000;
            void stopRecorder().then(() => {
              release();
              setStatus("capped");
            });
          }
        }, 100);
      }
      startedAt.current = Date.now();
      stoppedMs.current = 0;
      setMs(0);
      setLevels([]);
      r.start(250);
      setStatus("recording");
      return true;
    } catch (e) {
      release();
      setStatus("idle");
      setError(micErrorText(e instanceof DOMException ? e.name : undefined));
      return false;
    }
  }, [release, stopRecorder]);

  const finish = useCallback(async (): Promise<Recording | null> => {
    const took = stoppedMs.current || Date.now() - startedAt.current;
    await stopRecorder();
    release();
    setStatus("idle");
    const parts = chunks.current;
    chunks.current = [];
    rec.current = null;
    if (!parts.length) return null;
    return { blob: new Blob(parts, { type: type.current }), type: type.current, ms: Math.min(took, VOICE_MAX_S * 1000) };
  }, [release, stopRecorder]);

  const cancel = useCallback(() => {
    void stopRecorder().then(() => {
      chunks.current = [];
      rec.current = null;
    });
    release();
    setStatus("idle");
    setMs(0);
    setLevels([]);
  }, [release, stopRecorder]);

  return { status, ms, levels, error, start, finish, cancel, clearError: () => setError("") };
}
