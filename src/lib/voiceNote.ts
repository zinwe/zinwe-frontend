/**
 * CHAT-04 (F7): voice notes, the pure parts (no React, no DOM), so `node --test` covers them.
 *
 * Rules: DECISIONS L34 (max 2 minutes, `audio/webm` Opus on web, the file rule until Drive: it plays while the
 * sender's PC or browser is on), L35 (phone: hold, release to send, slide to cancel; desktop: click the mic, then
 * Cancel or Send), L36 (member web plays, never records), L72 / core C46 (a `voice_note: true` register carries a
 * name ending in webm/ogg/oga/opus/m4a/mp4, MIME audio/webm, audio/ogg or audio/mp4, `duration_s` ≤ 120).
 */

/** L34 / C46: a voice note is at most 2 minutes. */
export const VOICE_MAX_S = 120;
/** A tap shorter than this is not a voice note (phone hold): nothing is sent. */
export const VOICE_MIN_MS = 700;
/** Phone: slide this far left from where the finger went down and releasing cancels (board DashPhoneChat). */
export const CANCEL_SLIDE_PX = 96;
/** The names a voice note may have (C46). */
export const VOICE_EXTS: readonly string[] = ["webm", "ogg", "oga", "opus", "m4a", "mp4"];
/** The MIME types the server takes for a voice note (C46), without parameters. */
export const VOICE_MIMES: readonly string[] = ["audio/webm", "audio/ogg", "audio/mp4"];
/** What the recorder asks the browser for, best first (Chrome/Edge/Firefox: Opus in WebM or Ogg; Safari: MP4). */
export const RECORD_TYPES: readonly string[] = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/ogg", "audio/mp4"];

/** Playback speeds, in the order the speed button cycles them. */
export const SPEEDS: readonly number[] = [1, 1.5, 2];

export const VOICE_COPY = {
  recording: "Recording. Send it when you are done, or cancel.",
  hold: "Release to send",
  slide: "‹ Slide to cancel",
  releaseCancel: "Release to cancel",
  capped: "Voice notes can be up to 2 minutes. Send it, or cancel.",
  tooShort: "Hold the mic to record a voice note.",
  noMic: "Zinwe can't use your microphone. Allow it for this site in the browser, then try again.",
  noDevice: "No microphone was found. Plug one in, then try again.",
  micBusy: "Your microphone is in use by another app. Close it, then try again.",
  unsupported: "This browser can't record voice notes. Try Chrome, Edge or Firefox.",
  emailOnly: "A voice note goes to their PC. Pick Chat or Chat + email to send it.",
  memberWeb: "Voice notes are recorded in the Zinwe app on your PC or phone. You can play them here.",
  /** Member web (L34, L36): your own note was recorded in the Zinwe app on your PC or phone, which is off now. */
  memberOwnOffline: "You recorded this in the Zinwe app. It plays while that PC or phone is on.",
  cantPlay: "This voice note can't play in this browser. Download it instead.",
} as const;

/** "Fatima's PC is off. This plays when it is on again." (board DashChat, L34) */
export function offlineText(firstName: string): string {
  const who = firstName.trim();
  return who ? `${who}’s PC is off. This plays when it is on again.` : "The sender’s PC is off. This plays when it is on again.";
}

/** Your own voice note, recorded in another browser that is closed now. */
export const OWN_ELSEWHERE = "Recorded in another browser. It plays while Zinwe is open there.";

/** The next speed after `speed` (1 → 1.5 → 2 → 1). An unknown speed goes back to 1. */
export function nextSpeed(speed: number): number {
  const at = SPEEDS.indexOf(speed);
  return at < 0 ? SPEEDS[0] : SPEEDS[(at + 1) % SPEEDS.length];
}

/** "1x", "1.5x", "2x" (the button's words on the boards). */
export function speedLabel(speed: number): string {
  return `${speed}x`;
}

/** m:ss of a number of seconds (whole seconds, rounded down; never negative, never NaN). */
export function clockText(seconds: number): string {
  const s = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The player's time: "0:31" before it plays, "0:12 / 0:31" once started (board DashChat "Voice: playing"). */
export function playerTime(position: number, duration: number, started: boolean): string {
  return started ? `${clockText(position)} / ${clockText(duration)}` : clockText(duration);
}

/** The first type this browser can record (`supported` = MediaRecorder.isTypeSupported), or null. */
export function pickRecordType(supported: (type: string) => boolean): string | null {
  for (const type of RECORD_TYPES) {
    try {
      if (supported(type)) return type;
    } catch {
      // A browser that throws for a type: try the next one.
    }
  }
  return null;
}

/** "audio/webm;codecs=opus" → "audio/webm"; a recorder that says "video/webm" for sound only → "audio/webm". */
export function voiceMime(type: string): string {
  const base = (type || "").split(";")[0].trim().toLowerCase();
  if (base === "video/webm") return "audio/webm";
  if (base === "video/mp4" || base === "audio/x-m4a" || base === "audio/aac") return "audio/mp4";
  return VOICE_MIMES.includes(base) ? base : "audio/webm";
}

/** The file name a recording goes out with (C46: it must end in a sound file's extension). */
export function voiceFileName(type: string): string {
  const mime = voiceMime(type);
  const ext = mime === "audio/ogg" ? "ogg" : mime === "audio/mp4" ? "m4a" : "webm";
  return `Voice note.${ext}`;
}

/** The length the server gets: whole recording time in seconds, never above 2 minutes, at least 1. */
export function voiceSeconds(ms: number): number {
  const s = Math.max(0, ms) / 1000;
  return Math.max(1, Math.min(VOICE_MAX_S, Math.round(s * 10) / 10));
}

export function tooShort(ms: number): boolean {
  return ms < VOICE_MIN_MS;
}

const extOf = (name: string) => {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
};

/** A chat file the player shows: a sound file with a length and a voice note's file name (C46). */
export function isVoiceNote(file: { kind: string; name: string; duration_s: number | null } | null | undefined): boolean {
  return !!file && file.kind === "audio" && file.duration_s !== null && file.duration_s > 0 && VOICE_EXTS.includes(extOf(file.name));
}

/** Chat list and reply previews: "Voice note · 0:14". */
export function voicePreview(durationS: number | null | undefined): string {
  return `Voice note · ${clockText(durationS ?? 0)}`;
}

/** Phone hold: how far the finger slid left, 0…1 of the cancel distance (the hint fades as it goes). */
export function slideProgress(startX: number, x: number, threshold = CANCEL_SLIDE_PX): number {
  const moved = startX - x;
  return Math.max(0, Math.min(1, moved / threshold));
}

/** Phone hold: releasing now cancels. */
export function slideCancels(startX: number, x: number, threshold = CANCEL_SLIDE_PX): boolean {
  return startX - x >= threshold;
}

/** What happens on release (phone hold). */
export function releaseOutcome(heldMs: number, startX: number, x: number): "cancel" | "short" | "send" {
  if (slideCancels(startX, x)) return "cancel";
  if (tooShort(heldMs)) return "short";
  return "send";
}

/**
 * The player's bars: `n` heights 0.2…1 that are the same every time for the same file (a stable look; the server
 * keeps no waveform, and fetching the sound just to draw it would wake the sender's PC for nothing).
 */
export function waveBars(seed: string, n = 36): number[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  const out: number[] = [];
  for (let i = 0; i < n; i += 1) {
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    const v = (h % 1000) / 1000;
    out.push(Math.round((0.2 + 0.8 * v * v) * 100) / 100);
  }
  return out;
}

/** The recorder's live bars: the last `n` levels (0…1), padded at the start with quiet bars. */
export function liveBars(levels: readonly number[], n = 48): number[] {
  const tail = levels.slice(-n).map((v) => Math.max(0.08, Math.min(1, Number.isFinite(v) ? v : 0)));
  return [...Array.from({ length: Math.max(0, n - tail.length) }, () => 0.08), ...tail];
}

/** How many of `n` bars are "played" at this point of the note. */
export function playedBars(position: number, duration: number, n: number): number {
  if (!(duration > 0) || !(position > 0)) return 0;
  return Math.max(0, Math.min(n, Math.round((position / duration) * n)));
}

/** Root-mean-square level of one analyser frame (0…255 bytes centred on 128), scaled to 0…1. */
export function levelOf(frame: ArrayLike<number>): number {
  if (!frame.length) return 0;
  let sum = 0;
  for (let i = 0; i < frame.length; i += 1) {
    const v = (frame[i] - 128) / 128;
    sum += v * v;
  }
  return Math.min(1, Math.sqrt(sum / frame.length) * 3);
}

/** The microphone error a getUserMedia / recorder failure means, in plain words. */
export function micErrorText(name: string | undefined): string {
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return VOICE_COPY.noMic;
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") return VOICE_COPY.noDevice;
  // Permission was given, but the device can't be opened (held by another app, or a hardware fault).
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") return VOICE_COPY.micBusy;
  if (name === "unsupported") return VOICE_COPY.unsupported;
  return VOICE_COPY.noMic;
}

/**
 * The owner's composer shows the mic (F7) only when a voice note can go out as things stand: file sharing on, not
 * editing, an empty box, no file waiting, nothing sending, and not "Email only" to a person (a voice note goes to
 * their PC; a group has no email choice). Checked before recording, so a 2-minute note is never lost to a refusal.
 */
export function voiceMicOn(s: { canAttach: boolean; text: string; hasFile: boolean; pending: boolean; group: boolean; delivery: string }): boolean {
  return s.canAttach && !s.text.trim() && !s.hasFile && !s.pending && (s.group || s.delivery !== "email");
}
