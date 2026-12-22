/** CHAT-04 (F7): voice notes — record rules, file names (L72 / C46), playback speeds, phone slide-to-cancel. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CANCEL_SLIDE_PX,
  RECORD_TYPES,
  SPEEDS,
  VOICE_COPY,
  VOICE_EXTS,
  VOICE_MAX_S,
  clockText,
  isVoiceNote,
  levelOf,
  liveBars,
  micErrorText,
  nextSpeed,
  offlineText,
  pickRecordType,
  playedBars,
  playerTime,
  releaseOutcome,
  slideCancels,
  slideProgress,
  speedLabel,
  tooShort,
  voiceFileName,
  voiceMime,
  voicePreview,
  voiceSeconds,
  waveBars,
} from "../src/lib/voiceNote.ts";

test("speeds cycle 1x → 1.5x → 2x → 1x", () => {
  assert.deepEqual(SPEEDS, [1, 1.5, 2]);
  assert.equal(nextSpeed(1), 1.5);
  assert.equal(nextSpeed(1.5), 2);
  assert.equal(nextSpeed(2), 1);
  assert.equal(nextSpeed(3), 1);
  assert.equal(speedLabel(1), "1x");
  assert.equal(speedLabel(1.5), "1.5x");
  assert.equal(speedLabel(2), "2x");
});

test("clock and player time (board: 0:31, then 0:12 / 0:31)", () => {
  assert.equal(clockText(0), "0:00");
  assert.equal(clockText(31.9), "0:31");
  assert.equal(clockText(120), "2:00");
  assert.equal(clockText(Number.NaN), "0:00");
  assert.equal(clockText(-4), "0:00");
  assert.equal(playerTime(12.4, 31, true), "0:12 / 0:31");
  assert.equal(playerTime(0, 31, false), "0:31");
});

test("record type: best supported first, null when none", () => {
  assert.equal(pickRecordType(() => true), RECORD_TYPES[0]);
  assert.equal(pickRecordType((t) => t === "audio/mp4"), "audio/mp4");
  assert.equal(pickRecordType((t) => t.startsWith("audio/ogg")), "audio/ogg;codecs=opus");
  assert.equal(pickRecordType(() => false), null);
  assert.equal(
    pickRecordType((t) => {
      if (t.includes("webm")) throw new Error("boom");
      return t === "audio/ogg";
    }),
    "audio/ogg",
  );
});

test("C46 file rule: MIME without parameters, a voice note extension", () => {
  assert.equal(voiceMime("audio/webm;codecs=opus"), "audio/webm");
  assert.equal(voiceMime("video/webm"), "audio/webm");
  assert.equal(voiceMime("audio/ogg; codecs=opus"), "audio/ogg");
  assert.equal(voiceMime("audio/mp4"), "audio/mp4");
  assert.equal(voiceMime("audio/x-m4a"), "audio/mp4");
  assert.equal(voiceMime(""), "audio/webm");
  assert.equal(voiceMime("audio/wav"), "audio/webm");
  assert.equal(voiceFileName("audio/webm;codecs=opus"), "Voice note.webm");
  assert.equal(voiceFileName("audio/ogg"), "Voice note.ogg");
  assert.equal(voiceFileName("audio/mp4"), "Voice note.m4a");
  for (const t of RECORD_TYPES) {
    const ext = voiceFileName(t).split(".").pop() ?? "";
    assert.ok(VOICE_EXTS.includes(ext), `${t} → .${ext}`);
  }
});

test("length: 0.1 s precision, at least 1, never above 2 minutes (L34)", () => {
  assert.equal(VOICE_MAX_S, 120);
  assert.equal(voiceSeconds(31_440), 31.4);
  assert.equal(voiceSeconds(200), 1);
  assert.equal(voiceSeconds(-5), 1);
  assert.equal(voiceSeconds(125_000), 120);
  assert.equal(tooShort(300), true);
  assert.equal(tooShort(700), false);
});

test("which chat files get the voice player", () => {
  assert.equal(isVoiceNote({ kind: "audio", name: "Voice note.webm", duration_s: 14 }), true);
  assert.equal(isVoiceNote({ kind: "audio", name: "memo.OGA", duration_s: 3 }), true);
  assert.equal(isVoiceNote({ kind: "audio", name: "song.mp3", duration_s: 200 }), false);
  assert.equal(isVoiceNote({ kind: "audio", name: "Voice note.webm", duration_s: null }), false);
  assert.equal(isVoiceNote({ kind: "audio", name: "Voice note.webm", duration_s: 0 }), false);
  assert.equal(isVoiceNote({ kind: "video", name: "clip.mp4", duration_s: 9 }), false);
  assert.equal(isVoiceNote(null), false);
  assert.equal(voicePreview(14), "Voice note · 0:14");
  assert.equal(voicePreview(null), "Voice note · 0:00");
});

test("phone: hold to record, release to send, slide left to cancel (L35)", () => {
  assert.equal(slideProgress(300, 300), 0);
  assert.equal(slideProgress(300, 300 - CANCEL_SLIDE_PX / 2), 0.5);
  assert.equal(slideProgress(300, 0), 1);
  assert.equal(slideProgress(300, 400), 0);
  assert.equal(slideCancels(300, 300 - CANCEL_SLIDE_PX), true);
  assert.equal(slideCancels(300, 300 - CANCEL_SLIDE_PX + 1), false);
  assert.equal(releaseOutcome(5000, 300, 150), "cancel");
  assert.equal(releaseOutcome(200, 300, 300), "short");
  assert.equal(releaseOutcome(200, 300, 100), "cancel");
  assert.equal(releaseOutcome(5000, 300, 290), "send");
});

test("bars: stable per file, played share, live levels", () => {
  const a = waveBars("file-1");
  assert.equal(a.length, 36);
  assert.deepEqual(waveBars("file-1"), a);
  assert.notDeepEqual(waveBars("file-2"), a);
  assert.ok(a.every((v) => v >= 0.2 && v <= 1));
  assert.equal(playedBars(0, 31, 36), 0);
  assert.equal(playedBars(15.5, 31, 36), 18);
  assert.equal(playedBars(40, 31, 36), 36);
  assert.equal(playedBars(5, 0, 36), 0);
  const live = liveBars([0.5, 2, Number.NaN], 5);
  assert.deepEqual(live, [0.08, 0.08, 0.5, 1, 0.08]);
  assert.equal(liveBars(Array.from({ length: 60 }, () => 0.4), 48).length, 48);
  assert.equal(levelOf(new Uint8Array(64).fill(128)), 0);
  assert.ok(levelOf(Uint8Array.from({ length: 64 }, (_, i) => (i % 2 ? 200 : 56))) > 0.5);
  assert.equal(levelOf([]), 0);
});

test("words: offline sender, mic errors, member web", () => {
  assert.equal(offlineText("Fatima"), "Fatima’s PC is off. This plays when it is on again.");
  assert.equal(offlineText(" "), "The sender’s PC is off. This plays when it is on again.");
  assert.equal(micErrorText("NotAllowedError"), VOICE_COPY.noMic);
  assert.equal(micErrorText("NotFoundError"), VOICE_COPY.noDevice);
  assert.equal(micErrorText("unsupported"), VOICE_COPY.unsupported);
  assert.equal(micErrorText(undefined), VOICE_COPY.noMic);
  assert.match(VOICE_COPY.memberWeb, /Zinwe app/);
});

test("chat list preview: a voice note reads Voice note · m:ss, other files keep 📎 name", async () => {
  const { previewText } = await import("../src/lib/chatFileModel.ts");
  assert.equal(previewText("📎 Voice note.webm (40 KB)", { name: "Voice note.webm", kind: "audio", duration_s: 14 }), "Voice note · 0:14");
  assert.equal(previewText("x", { name: "song.mp3", kind: "audio", duration_s: 200 }), "📎 song.mp3");
  assert.equal(previewText("x", { name: "Quote.pdf" }), "📎 Quote.pdf");
});
