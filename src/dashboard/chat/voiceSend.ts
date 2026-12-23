/**
 * CHAT-04 (F7): send a recorded voice note from the owner's browser. Same path as any shared file (v1.5 round 2):
 * keep it in this browser (OPFS), register it with `voice_note: true` + `duration_s` (L72 / C46), remember it here,
 * then post the chat line with its `file_id`. The server never keeps the sound; it plays while this browser is open.
 */
import { patchChatFile, registerChatFile, type ChatFile } from "../../lib/api";
import { voiceFileName, voiceMime, voiceSeconds } from "../../lib/voiceNote";
import { addHeld, askPersist, browserId, dropHeldFile, holdFile, sha256Of } from "./fileHold";
import type { DriveTarget } from "../../lib/driveModel";
import { registerDriveFile } from "../../lib/api/driveFiles";
import { loadConfig, startUpload } from "./driveStore";

export interface Recording {
  blob: Blob;
  /** The recorder's MIME type (may carry ";codecs=opus"). */
  type: string;
  ms: number;
}

/**
 * Keep + register the note; resolves with the file, ready for `post(file.id)`. v1.8: with a `target` and a Drive
 * block, it registers with `target` + `voice_note` (decide turns "ask" into Drive, no sheet) and uploads in the
 * background when the server opens a session; without one, exactly v1.7.
 */
export async function registerVoiceNote(rec: Recording, chat: string, target?: DriveTarget | null): Promise<ChatFile> {
  askPersist();
  const mime = voiceMime(rec.type || rec.blob.type);
  const name = voiceFileName(mime);
  const file = new File([rec.blob], name, { type: mime });
  const ref = await holdFile(file);
  let made: ChatFile;
  try {
    const base = { name, size: file.size, mime, local_ref: ref, duration_s: voiceSeconds(rec.ms), browser_id: browserId(), voice_note: true };
    // GET {P} unreachable right now: send as v1.7 (kept here) rather than fail the note.
    const cfg = target ? await loadConfig("owner").catch(() => null) : null;
    if (target && cfg?.drive) {
      const reg = await registerDriveFile("owner", { ...base, target });
      made = reg.file;
      if (reg.upload) void startUpload("owner", made.id, file, reg.upload);
    } else {
      made = await registerChatFile(base);
    }
  } catch (e) {
    void dropHeldFile(ref);
    throw e;
  }
  addHeld({ id: made.id, ref, name, size: file.size, mime, kind: made.kind, at: Date.now(), chat });
  void sha256Of(file).then((sha) => {
    if (sha) void patchChatFile(made.id, { sha256: sha }).catch(() => undefined);
  });
  return made;
}
