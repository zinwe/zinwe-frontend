/**
 * FILE-04 / FILE-05 (U4, U8): what Send does with the files in a composer's tray, pure (every effect is injected), so
 * node --test drives every path (tests/v18-drive-b.test.ts). `useAttach` wires it to OPFS, the register calls, the
 * Drive upload and the composer's post.
 *
 * 1. v1.8 with a place and a Drive block: decide each new file (the client copy of `decide`; the server's answer
 *    wins). A refusal marks that tile (no Retry); a rule "ask" opens the sheet once; Cancel sends nothing.
 * 2. Each file not registered yet:
 *    - member (Drive only): register without `local_ref` → upload to the session → only then its line. The file id
 *      is kept as soon as the server gives it, so a Retry after a failed upload resumes that same registration (and
 *      the same Google session) instead of registering again from byte 0;
 *    - owner: keep the file in this browser, register (`store_choice_required` asks again), the line goes now and the
 *      bytes go to Drive in the background; v1.7 (no place or no Drive block) registers exactly as before.
 * 3. Post one line per file in order, the caption on the last. Each tray file has ONE `client_ref`, reused on every
 *    retry (core C49 de-duplicates it), so a post whose answer was lost is never made twice.
 * A failure marks the tile it happened on; `wrong_target` / `upload_not_done` / a stale `file_id` forget the
 * registration so Retry registers it again.
 */
import { captionFor, FILE_COPY, sendFailure, type ChatFile, type FileKind, type TileStatus } from "../../lib/chatFileModel.ts";
import { decide, isNeedPcReason, needPcText, type Decision, type DriveConfig, type DriveTarget } from "../../lib/driveModel.ts";
import type { Session } from "../../lib/driveUpload.ts";

export const DRIVE_FAILED = "Couldn't send to Google Drive. Try again.";

export interface SendItem {
  key: string;
  name: string;
  size: number;
  mime: string;
  kind: FileKind;
  /** Registered (or a Drive pick's id). */
  fileId: string | null;
  posted: boolean;
  /** A file picked "From Drive" (posted with `file_ref`; nothing to upload). */
  ref: ChatFile | null;
  /** Member Drive path: the bytes reached Google and `drive/done/` went through. */
  uploaded: boolean;
  /** One per tray file, reused on every retry of its line. */
  clientRef: string;
}

export type ItemPatch = Partial<{ status: TileStatus; fileId: string | null; posted: boolean; uploaded: boolean }>;

/** What `useAttach` reads off an error (the real classes live in the API modules). */
export interface ErrorFacts {
  aborted: boolean;
  api: boolean;
  status: number;
  message: string;
  code: string;
  /** `files_need_pc` reason. */
  reason: string;
  /** A 400 on `file_id` (the registration went stale). */
  fileIdField: boolean;
  noRoom: boolean;
}

export interface Registration {
  fileId: string;
  upload: Session | null;
}

export interface SendDeps<T> {
  member: boolean;
  target: DriveTarget | null;
  /** The route's Drive block (null = an old backend: v1.7 exactly). */
  drive: DriveConfig | null;
  caption: string;
  batchId?: string;
  patch(key: string, change: ItemPatch): void;
  askWhere(count: number): Promise<"drive" | "pc" | null>;
  /** Member Drive path: register without `local_ref`. */
  registerMember(it: SendItem): Promise<Registration>;
  /** Member Drive path: send the bytes (`session` from the register call, or null = resume / a new one). True = done. */
  uploadMember(it: SendItem, fileId: string, session: Session | null, onProgress: (p: number) => void): Promise<boolean>;
  /** Owner: keep the file in this browser; resolves with its OPFS name. */
  hold(it: SendItem, onProgress: (p: number) => void): Promise<string>;
  /** Owner: register (`store` null = the client's decision / v1.7). */
  registerOwner(it: SendItem, localRef: string, store: "drive" | "pc" | null, viaDrive: boolean): Promise<Registration>;
  /** Owner: the background upload after the line is out. */
  uploadOwner(it: SendItem, fileId: string, session: Session): void;
  /** The server didn't take a held file: drop its copy. */
  dropHold(localRef: string): void;
  /** A held file was registered: remember it here. */
  kept(it: SendItem, fileId: string, localRef: string): void;
  /** Forget a stale registration (and its copy here). */
  forget(fileId: string): void;
  post(fileId: string, caption: string, last: boolean, name: string, ref: boolean, clientRef: string): Promise<T>;
  facts(error: unknown): ErrorFacts;
  onSharingOff?(): void;
}

class DriveSendFailed extends Error {
  constructor() {
    super("drive_failed");
    this.name = "DriveSendFailed";
  }
}

class AskCancelled extends Error {
  constructor() {
    super("cancelled");
    this.name = "AskCancelled";
  }
}

/** Send `list` (the tray's files not posted yet, in order). Resolves with each post's answer, or undefined. */
export async function runSend<T>(list: readonly SendItem[], deps: SendDeps<T>): Promise<T[] | undefined> {
  const work = list.map((it) => ({ ...it }));
  if (!work.length) return undefined;
  const viaDrive = !!(deps.target && deps.drive);
  const patch = (it: SendItem, change: ItemPatch) => {
    Object.assign(it, change);
    deps.patch(it.key, change);
  };
  let current: SendItem | null = null;
  try {
    // 0. Where each new file goes.
    let choice: "drive" | "pc" | null = null;
    if (viaDrive && deps.target) {
      const fresh = work.filter((it) => !it.fileId && !it.ref);
      const decisions = new Map<string, Decision>(fresh.map((it) => [it.key, decide(deps.drive, it.kind, it.size, deps.target as DriveTarget)]));
      for (const it of fresh) {
        const d = decisions.get(it.key) as Decision;
        if ("refused" in d) {
          patch(it, { status: { s: "failed", message: needPcText(d.refused, d.kind, d.overMb), retry: false } });
          return undefined;
        }
      }
      const asks = fresh.filter((it) => {
        const d = decisions.get(it.key) as Decision;
        return "store" in d && d.store === "ask";
      });
      if (asks.length) {
        choice = await deps.askWhere(asks.length);
        if (!choice) return undefined;
      }
    }
    // 1. Register (and for a member, upload) every file that needs it.
    for (const it of work) {
      current = it;
      if (it.ref) {
        it.fileId = it.ref.id;
        continue;
      }
      if (viaDrive && deps.member) {
        let session: Session | null = null;
        if (!it.fileId) {
          patch(it, { status: { s: "registering" } });
          const reg = await deps.registerMember(it);
          session = reg.upload;
          // Kept at once: a failed upload's Retry resumes this registration, never a new one.
          patch(it, { fileId: reg.fileId, uploaded: !reg.upload });
        }
        if (!it.uploaded) {
          patch(it, { status: { s: "uploading", progress: 0 } });
          const ok = await deps.uploadMember(it, it.fileId as string, session, (p) => patch(it, { status: { s: "uploading", progress: p } }));
          if (!ok) throw new DriveSendFailed();
          patch(it, { uploaded: true, status: { s: "registering" } });
        }
        continue;
      }
      if (it.fileId) continue;
      patch(it, { status: { s: "holding", progress: 0 } });
      let shown = 0;
      const localRef = await deps.hold(it, (p) => {
        const pct = Math.floor(p * 100);
        if (pct === shown) return;
        shown = pct;
        patch(it, { status: { s: "holding", progress: p } });
      });
      patch(it, { status: { s: "registering" } });
      let reg: Registration;
      try {
        try {
          reg = await deps.registerOwner(it, localRef, choice, viaDrive);
        } catch (e) {
          // The rules changed since the sheet was read: ask, then register with the answer.
          if (!viaDrive || deps.facts(e).code !== "store_choice_required") throw e;
          const picked = await deps.askWhere(1);
          if (!picked) throw new AskCancelled();
          choice = picked;
          reg = await deps.registerOwner(it, localRef, picked, viaDrive);
        }
      } catch (e) {
        deps.dropHold(localRef);
        throw e;
      }
      deps.kept(it, reg.fileId, localRef);
      patch(it, { fileId: reg.fileId, status: { s: "registering" } });
      // Owner files go to the line now; the bytes go to Drive in the background (the card shows the %).
      if (viaDrive && reg.upload) deps.uploadOwner(it, reg.fileId, reg.upload);
    }
    // 2. The lines, in order; the caption on the last; one client_ref per file, kept across retries.
    const results: T[] = [];
    for (let i = 0; i < work.length; i += 1) {
      const it = work[i];
      current = it;
      patch(it, { status: { s: "posting" } });
      results.push(await deps.post(it.fileId as string, captionFor(i, work.length, deps.caption), i === work.length - 1, it.ref?.name ?? it.name, !!it.ref, it.clientRef));
      patch(it, { posted: true, status: { s: "sent" } });
    }
    return results;
  } catch (e) {
    if (e instanceof AskCancelled) return undefined;
    const f = deps.facts(e);
    if (f.aborted) return undefined;
    if (f.api) {
      // The registration went stale (already used, dropped, the place went private): register it again on Retry.
      if ((f.fileIdField || f.code === "wrong_target" || f.code === "upload_not_done") && current && !current.ref) {
        if (current.fileId) deps.forget(current.fileId);
        patch(current, { fileId: null, uploaded: false });
      }
      if (f.status === 403 && f.message === FILE_COPY.off) deps.onSharingOff?.();
    }
    let failed = sendFailure(f.noRoom ? { noRoom: true } : f.api ? { status: f.status, message: f.message } : null);
    if (f.code === "files_need_pc") {
      failed = { s: "failed", message: isNeedPcReason(f.reason) ? needPcText(f.reason, current?.kind) : f.message, retry: false };
    } else if (f.code === "file_ref_not_drive" || f.code === "drive_disconnected" || f.code === "drive_broken") {
      failed = { s: "failed", message: f.api ? f.message : DRIVE_FAILED, retry: false };
    } else if (e instanceof DriveSendFailed) {
      failed = { s: "failed", message: DRIVE_FAILED, retry: true };
    }
    if (current) patch(current, { status: failed });
    return undefined;
  }
}
