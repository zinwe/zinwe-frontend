/**
 * CHAT-04 (F7; boards DashChat "Voice: playing" / DashPhoneChat; DECISIONS L34, L36): the voice-note bubble.
 * Orange play/pause, bars (played part orange), "0:31" → "0:12 / 0:31", a speed pill 1x → 1.5x → 2x.
 *
 * Where the sound comes from (files stay on the sender's device, L34):
 * - your own note, kept in this browser → played from that copy (`local`);
 * - anyone else's → a ticket (`getTicket`: the owner route, or the member route F4 on the member web), then the relay's
 *   inline URL. When the sender's PC is off: "{name}'s PC is off. This plays when it is on again." and a grey play;
 *   it checks again every 30 s while shown.
 * Used by the owner's FileBubbleBody (every thread) and by the member web's chat. No recording here (see VoiceRecorder).
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import type { ChatFile, FileTicket } from "../../lib/chatFileModel";
import { RECHECK_MS } from "../../lib/chatFileModel";
import { OWN_ELSEWHERE, VOICE_COPY, nextSpeed, offlineText, playedBars, playerTime, speedLabel, waveBars } from "../../lib/voiceNote";
import "../../styles/dash13/voice.css";

type Phase = "idle" | "loading" | "playing" | "paused" | "offline" | "error";

export interface VoicePlayerProps {
  file: Pick<ChatFile, "id" | "duration_s" | "mime" | "name">;
  /** The sender's first name (the offline line names them). */
  first: string;
  /** Your own note. */
  mine: boolean;
  /** Your own note, kept in this browser (OPFS): resolves with the sound, or null when it isn't here. */
  local?: () => Promise<Blob | null>;
  getTicket: (id: string) => Promise<FileTicket>;
  /** Is the sender's device there for this ticket? */
  isOnline: (ticket: FileTicket) => Promise<boolean>;
  /** Width class: in a thread bubble (default) or compact. */
  compact?: boolean;
  /** Your own note whose copy isn't here and whose device is off (default: the owner's "another browser" line). */
  ownOffline?: string;
}

const BARS = 36;

/** Set up the audio element (outside the component, so React's rules see no render-time mutation). */
function wire(el: HTMLAudioElement, src: string, speed: number, on: { time: () => void; ended: () => void; failed: () => void }): void {
  el.preload = "auto";
  el.playbackRate = speed;
  el.ontimeupdate = on.time;
  el.onended = on.ended;
  el.onerror = on.failed;
  if (el.src !== src) el.src = src;
}

function setRate(el: HTMLAudioElement | null, speed: number): void {
  if (el) el.playbackRate = speed;
}

export function VoicePlayer({ file, first, mine, local, getTicket, isOnline, compact = false, ownOffline = OWN_ELSEWHERE }: VoicePlayerProps): ReactElement {
  const audio = useRef<HTMLAudioElement | null>(null);
  const objectUrl = useRef<string | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [pos, setPos] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState("");
  const duration = file.duration_s ?? 0;
  const bars = waveBars(file.id, BARS);
  const played = playedBars(pos, duration, BARS);

  useEffect(
    () => () => {
      audio.current?.pause();
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    },
    [],
  );

  const source = useCallback(async (): Promise<string | "offline"> => {
    if (local) {
      const blob = await local();
      if (blob) {
        if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
        objectUrl.current = URL.createObjectURL(blob);
        return objectUrl.current;
      }
    }
    const ticket = await getTicket(file.id);
    if (!(await isOnline(ticket))) return "offline";
    return ticket.inline_url;
  }, [file.id, getTicket, isOnline, local]);

  const start = useCallback(async () => {
    setError("");
    setPhase("loading");
    try {
      const src = await source();
      if (src === "offline") {
        setPhase("offline");
        return;
      }
      const el = audio.current ?? new Audio();
      audio.current = el;
      wire(el, src, speed, {
        time: () => setPos(el.currentTime),
        ended: () => {
          setPhase("paused");
          setPos(0);
          setStarted(false);
        },
        failed: () => {
          setPhase("error");
          setError(VOICE_COPY.cantPlay);
        },
      });
      await el.play();
      setStarted(true);
      setPhase("playing");
    } catch (e) {
      setPhase("error");
      const status = (e as { status?: number } | null)?.status;
      setError(status === 410 ? "This voice note isn't shared any more." : e instanceof DOMException && e.name === "NotSupportedError" ? VOICE_COPY.cantPlay : "Couldn't play it. Try again.");
    }
  }, [source, speed]);

  // Offline: look again now and then (the PC may come back), without playing by surprise.
  useEffect(() => {
    if (phase !== "offline") return;
    const id = window.setInterval(() => {
      void getTicket(file.id)
        .then((t) => isOnline(t))
        .then((on) => {
          if (on) setPhase("idle");
        })
        .catch(() => undefined);
    }, RECHECK_MS);
    return () => window.clearInterval(id);
  }, [phase, file.id, getTicket, isOnline]);

  const toggle = () => {
    const el = audio.current;
    if (phase === "playing" && el) {
      el.pause();
      setPhase("paused");
      return;
    }
    if (phase === "paused" && el && el.src) {
      setRate(el, speed);
      void el.play().then(() => setPhase("playing"), () => void start());
      setStarted(true);
      return;
    }
    if (phase === "loading") return;
    void start();
  };

  const changeSpeed = () => {
    const next = nextSpeed(speed);
    setSpeed(next);
    setRate(audio.current, next);
  };

  const offline = phase === "offline";
  const label = phase === "playing" ? "Pause voice note" : "Play voice note";
  return (
    <span className={`vn${mine ? " mine" : ""}${offline ? " off" : ""}${compact ? " compact" : ""}`} data-phase={phase}>
      <span className="vn-row">
        <button type="button" className="vn-play" aria-label={label} onClick={toggle} disabled={phase === "loading"}>
          {phase === "loading" ? (
            <span className="vn-spin" aria-hidden="true" />
          ) : phase === "playing" ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <rect x="6" y="5" width="4" height="14" rx="1" />
              <rect x="14" y="5" width="4" height="14" rx="1" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 5.5v13l10-6.5-10-6.5Z" />
            </svg>
          )}
        </button>
        <span className="vn-bars" aria-hidden="true">
          {bars.map((h, i) => (
            <i key={i} className={i < played ? "on" : undefined} style={{ height: `${Math.round(h * 100)}%` }} />
          ))}
        </span>
        <span className="vn-time" aria-label={`Voice note, ${playerTime(pos, duration, false)} long`}>
          {playerTime(pos, duration, started)}
        </span>
        <button type="button" className="vn-speed" aria-label={`Speed ${speedLabel(speed)}. Change speed`} onClick={changeSpeed}>
          {speedLabel(speed)}
        </button>
      </span>
      {offline ? <span className="vn-note">{mine ? ownOffline : offlineText(first)}</span> : null}
      {phase === "error" && error ? (
        <span className="vn-note err" role="alert">
          {error}
        </span>
      ) : null}
    </span>
  );
}
