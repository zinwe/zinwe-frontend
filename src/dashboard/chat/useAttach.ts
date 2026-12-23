import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import {
  ApiError,
  captionFor,
  checkPicks,
  FILE_COPY,
  isAbortError,
  kindOf,
  MAX_FILES,
  patchChatFile,
  registerChatFile,
  sendFailure,
  tileView,
  type FileKind,
  type PickNote,
  type TileStatus,
  type TileView,
} from "../../lib/api";
import { addHeld, askPersist, browserId, dropHeldFile, holdFile, newBatchId, NoRoom, opfsSupported, removeHeld, sha256Of } from "./fileHold";
import { makePreview, type LocalPreview } from "./filePreview";
import { fileMaxBytes, rememberSharingOff } from "./fileSharing";
import type { ChatFile } from "../../lib/chatFileModel";
import { decide, isNeedPcReason, MENU_COPY, needPcText, refKind, type Decision, type DriveTarget } from "../../lib/driveModel";
import { DriveApiError, errorCode, registerDriveFile, type FileRoute } from "../../lib/api/driveFiles";
import { startUpload, useFilesConfig } from "./driveStore";

/** v1.8: where a composer's files go. Leave out for the v1.7 behaviour (no target, the owner route). */
export interface AttachOptions {
  /** "owner" (dashboard, Token) or "member" (member web: can't hold a file; everything goes through Drive). */
  route?: FileRoute;
  /** The place the files are for (§3.6 `target`). null = not known yet: the v1.7 path. */
  target?: DriveTarget | null;
  /** A task's files: no videos in the picker (L38), up to 20 files. */
  forTask?: boolean;
  /** Files per send / per tray (10 in chat, 20 on a task). */
  maxFiles?: number;
  /** The company's name, for the member menu line ("Goes to Kitecrest Digital's Google Drive."). */
  company?: string;
}

export const DRIVE_FAILED = "Couldn't send to Google Drive. Try again.";

/** One picked file in the send tray. */
export interface TrayItem {
  key: string;
  file: File;
  kind: FileKind;
  /** null while it is being made; then the tile's picture (or none: the type icon). */
  preview: LocalPreview | null;
  status: TileStatus;
  view: TileView;
  /** Registered (kept in this browser, the server has its record). */
  fileId: string | null;
  /** Its line was posted. */
  posted: boolean;
  /** v1.8: a file picked "From Drive" (posted with `file_ref`; nothing to upload). */
  ref: ChatFile | null;
}

export interface Attach {
  items: TrayItem[];
  /** What a pick refused (too big, too many, no room), shown under the tray. */
  notes: PickNote[];
  /** Files wait to go. */
  has: boolean;
  /** Sending now: ✕, Add more and Send wait. */
  busy: boolean;
  /** A file can't go as it is (a refusal without Retry): remove it first. */
  blocksSend: boolean;
  /** A send failed and can be tried again. */
  canRetry: boolean;
  /** The plan's per-file limit. */
  maxBytes: number;
  add: (files: File[]) => void;
  remove: (key: string) => void;
  /**
   * Send every file: copy each into this browser and register it (same batch_id), then post one line per file
   * in order, the caption on the last. Resolves with what each `post` returned, or undefined when something failed
   * (its tile says why; Send again picks up where it stopped).
   */
  send: <T>(post: (fileId: string, caption: string, last: boolean, name: string, ref: boolean) => Promise<T>, opts: { caption: string; chat: string }) => Promise<T[] | undefined>;
  // ---- v1.8 Drive ----
  /** The route this composer sends on. */
  route: FileRoute;
  /** A task's files (no videos, 20 files). */
  forTask: boolean;
  /** Files per tray. */
  maxFiles: number;
  /** "From Drive" is offered (Drive connected and the place known). */
  driveOn: boolean;
  /** "From this computer" can be used; when not, `localOff` says why (member private chat, Drive off). */
  localOn: boolean;
  localOff: string | null;
  /** The member menu's "From this computer" hint. */
  localHint: string | null;
  /** Add files picked in the Drive picker (sent with `file_ref`). */
  addRefs: (files: ChatFile[]) => void;
  /** The /drive picker: open with a search, or closed. */
  picker: { q: string; typed: boolean } | null;
  /** `typed` = opened by `/drive …` in the message box (the box keeps the focus and feeds the search). */
  openPicker: (q?: string, typed?: boolean) => void;
  closePicker: () => void;
  /** The ask sheet ("Where should these files go?"), while it waits for an answer. */
  ask: { count: number; keepDays: number | null } | null;
  answerAsk: (choice: "drive" | "pc" | null) => void;
}

let seq = 0;

/**
 * The files waiting in a composer (v1.5 round 2, BRIEF2 §4): the attach menu adds up to 10, each with a preview;
 * Send keeps them in this browser (OPFS), registers them and posts their lines.
 */
export function useAttach(options: AttachOptions = {}): Attach {
  const route: FileRoute = options.route ?? "owner";
  const target = options.target ?? null;
  const forTask = !!options.forTask;
  const maxFiles = options.maxFiles ?? MAX_FILES;
  const config = useFilesConfig(route, !!target);
  const drive = target ? (config?.drive ?? null) : null;
  const member = route === "member";
  const [picker, setPicker] = useState<{ q: string; typed: boolean } | null>(null);
  const openPicker = useCallback((q = "", typed = false) => setPicker((p) => (p && p.q === q && p.typed === typed ? p : { q, typed })), []);
  const closePicker = useCallback(() => setPicker(null), []);
  const [ask, setAsk] = useState<{ count: number; keepDays: number | null } | null>(null);
  const asking = useRef<((choice: "drive" | "pc" | null) => void) | null>(null);
  const [items, setItems] = useState<TrayItem[]>([]);
  const [notes, setNotes] = useState<PickNote[]>([]);
  const [busy, setBusy] = useState(false);
  const live = useRef<TrayItem[]>([]);
  const batch = useRef<string | null>(null);
  const ctrl = useRef<AbortController | null>(null);
  const alive = useRef(true);
  /** Previews being made: Send waits for a file's preview so the server gets its picture. */
  const making = useRef(new Map<string, Promise<LocalPreview>>());
  useLayoutEffect(() => {
    live.current = items;
  }, [items]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      ctrl.current?.abort();
      live.current.forEach((it) => it.preview?.url && URL.revokeObjectURL(it.preview.url));
    };
  }, []);

  const patch = useCallback((key: string, change: Partial<Pick<TrayItem, "preview" | "status" | "fileId" | "posted">>) => {
    if (!alive.current) return;
    setItems((list) =>
      list.map((it) => {
        if (it.key !== key) return it;
        const next = { ...it, ...change };
        return { ...next, view: tileView(next.status, next.file.size) };
      }),
    );
  }, []);

  const add = useCallback(
    (files: File[]) => {
      if (!files.length) return;
      const max = member ? (config?.max_bytes ?? fileMaxBytes()) : fileMaxBytes();
      if (!member && !opfsSupported()) {
        setNotes([{ name: "", text: FILE_COPY.noOpfs }]);
        return;
      }
      const { take, notes: refused } = checkPicks(files, live.current.length, max, maxFiles);
      // Tasks take no videos (L38).
      const keep = forTask ? take.filter((i) => kindOf(files[i].name, files[i].type) !== "video") : take;
      if (keep.length < take.length) refused.push({ name: "", text: "Videos can't be added to a task." });
      setNotes(refused);
      const added: TrayItem[] = keep.map((i) => {
        const file = files[i];
        const status: TileStatus = { s: "ready" };
        return { key: `f${++seq}`, file, kind: kindOf(file.name, file.type), preview: null, status, view: tileView(status, file.size), fileId: null, posted: false, ref: null };
      });
      if (!added.length) return;
      setItems((list) => [...list, ...added]);
      for (const it of added) {
        const made = makePreview(it.file);
        making.current.set(it.key, made);
        void made.then((preview) => {
          making.current.delete(it.key);
          if (!alive.current || !live.current.some((x) => x.key === it.key)) {
            if (preview.url) URL.revokeObjectURL(preview.url);
            return;
          }
          patch(it.key, { preview });
        });
      }
    },
    [patch, member, config, maxFiles, forTask],
  );

  const addRefs = useCallback(
    (files: ChatFile[]) => {
      const have = new Set(live.current.map((it) => it.ref?.id).filter(Boolean));
      const room = Math.max(0, maxFiles - live.current.length);
      const fresh = files.filter((f) => !have.has(f.id) && !(forTask && f.kind === "video"));
      const added: TrayItem[] = fresh.slice(0, room).map((f) => {
        const status: TileStatus = { s: "ready" };
        const kind = refKind(f);
        return { key: `f${++seq}`, file: new File([], f.name, { type: f.mime }), kind, preview: null, status, view: tileView(status, f.size), fileId: f.id, posted: false, ref: f };
      });
      setNotes(fresh.length > room ? [{ name: "", text: maxFiles === MAX_FILES ? FILE_COPY.tooMany : `You can add up to ${maxFiles} files.` }] : []);
      if (added.length) setItems((list) => [...list, ...added]);
      setPicker(null);
    },
    [maxFiles, forTask],
  );

  const answerAsk = useCallback((choice: "drive" | "pc" | null) => {
    const resolve = asking.current;
    asking.current = null;
    setAsk(null);
    resolve?.(choice);
  }, []);

  const remove = useCallback((key: string) => {
    const it = live.current.find((x) => x.key === key);
    if (!it) return;
    if (it.preview?.url) URL.revokeObjectURL(it.preview.url);
    // Registered but never posted: forget it here (the server drops unattached files itself).
    if (it.fileId && !it.posted && !it.ref) removeHeld(it.fileId);
    setItems((list) => list.filter((x) => x.key !== key));
    setNotes([]);
    if (live.current.length <= 1) batch.current = null;
  }, []);

  /** Ask where the files go (owner, rule "ask"): resolves with the choice, or null for Cancel. */
  const askWhere = (count: number): Promise<"drive" | "pc" | null> =>
    new Promise((resolve) => {
      asking.current?.(null);
      asking.current = resolve;
      setAsk({ count, keepDays: config?.keep_days ?? null });
    });

  const send = async <T,>(post: (fileId: string, caption: string, last: boolean, name: string, ref: boolean) => Promise<T>, { caption, chat }: { caption: string; chat: string }): Promise<T[] | undefined> => {
    const list = live.current.filter((it) => !it.posted);
    if (!list.length || busy) return undefined;
    // v1.8: a place and a Drive block = the Drive path; otherwise exactly v1.7 (no `target`).
    const viaDrive = !!(target && drive);
    const needsLocal = list.some((it) => !it.ref && !it.fileId);
    if (!member && needsLocal && !opfsSupported()) {
      setNotes([{ name: "", text: FILE_COPY.noOpfs }]);
      return undefined;
    }
    if (!member && needsLocal) askPersist();
    const c = new AbortController();
    ctrl.current = c;
    setBusy(true);
    setNotes([]);
    // One batch for everything in the tray (a Retry after a partial send keeps it).
    const together = live.current.length > 1;
    if (together && !batch.current) batch.current = newBatchId();
    const batchId = together ? (batch.current ?? undefined) : undefined;
    const ids = new Map<string, string>(list.filter((it) => it.fileId).map((it) => [it.key, it.fileId as string]));
    let current: TrayItem | null = null;
    try {
      // 0. v1.8: where each new file goes (the client copy of decide; the server's answer wins).
      let choice: "drive" | "pc" | null = null;
      if (viaDrive && target) {
        const fresh = list.filter((it) => !ids.has(it.key));
        const decisions = new Map<string, Decision>(fresh.map((it) => [it.key, decide(drive, it.kind, it.file.size, target)]));
        for (const it of fresh) {
          const d = decisions.get(it.key) as Decision;
          if ("refused" in d) {
            patch(it.key, { status: { s: "failed", message: needPcText(d.refused, d.kind, d.overMb), retry: false } });
            return undefined;
          }
        }
        const asks = fresh.filter((it) => {
          const d = decisions.get(it.key) as Decision;
          return "store" in d && d.store === "ask";
        });
        if (asks.length) {
          choice = await askWhere(asks.length);
          if (!choice) return undefined;
        }
      }
      // 1. Keep each file in this browser (owner) and register it; a member's file goes to Drive first.
      for (const it of list) {
        current = it;
        if (ids.has(it.key)) continue;
        const preview = it.preview ?? (await making.current.get(it.key)) ?? null;
        if (viaDrive && target && member) {
          patch(it.key, { status: { s: "registering" } });
          const reg = await registerOnce(() =>
            registerDriveFile(
              "member",
              { name: it.file.name, size: it.file.size, mime: it.file.type || "application/octet-stream", thumb_b64: preview?.b64, width: preview?.width, height: preview?.height, duration_s: preview?.duration_s, batch_id: batchId, target },
              c.signal,
            ),
          );
          if (reg.upload) {
            patch(it.key, { status: { s: "uploading", progress: 0 } });
            const done = await startUpload("member", reg.file.id, it.file, reg.upload, c.signal, (p) => patch(it.key, { status: { s: "uploading", progress: p } }));
            if (!done) throw new DriveSendFailed();
          }
          ids.set(it.key, reg.file.id);
          patch(it.key, { fileId: reg.file.id, status: { s: "registering" } });
          continue;
        }
        patch(it.key, { status: { s: "holding", progress: 0 } });
        // The tile's % moves in whole steps (a big copy has thousands of chunks).
        let shown = 0;
        const ref = await holdFile(it.file, {
          signal: c.signal,
          onProgress: (p) => {
            const pct = Math.floor(p * 100);
            if (pct === shown) return;
            shown = pct;
            patch(it.key, { status: { s: "holding", progress: p } });
          },
        });
        patch(it.key, { status: { s: "registering" } });
        let made: ChatFile;
        try {
          const base = {
            name: it.file.name,
            size: it.file.size,
            mime: it.file.type || "application/octet-stream",
            local_ref: ref,
            thumb_b64: preview?.b64,
            width: preview?.width,
            height: preview?.height,
            duration_s: preview?.duration_s,
            batch_id: batchId,
            browser_id: browserId(),
          };
          if (viaDrive && target) {
            const reg = await registerOnce(
              (store) => registerDriveFile("owner", { ...base, target, store_choice: store ?? choice }, c.signal),
              async () => (choice = await askWhere(1)),
            );
            made = reg.file;
            // Owner files go to the line now; the bytes go to Drive in the background (the card shows the %).
            if (reg.upload) void startUpload("owner", made.id, it.file, reg.upload);
          } else {
            made = await registerChatFile(base, c.signal);
          }
        } catch (e) {
          // The server didn't take it: don't keep the copy.
          void dropHeldFile(ref);
          throw e;
        }
        addHeld({ id: made.id, ref, name: it.file.name, size: it.file.size, mime: it.file.type, kind: made.kind, at: Date.now(), chat });
        ids.set(it.key, made.id);
        patch(it.key, { fileId: made.id, status: { s: "registering" } });
        // The hash follows when it is ready (small files only).
        void sha256Of(it.file).then((sha) => {
          if (sha) void patchChatFile(made.id, { sha256: sha }).catch(() => undefined);
        });
      }
      // 2. Post the lines in order; the caption goes on the last.
      const results: T[] = [];
      for (let i = 0; i < list.length; i += 1) {
        const it = list[i];
        current = it;
        patch(it.key, { status: { s: "posting" } });
        results.push(await post(ids.get(it.key) as string, captionFor(i, list.length, caption), i === list.length - 1, it.ref?.name ?? it.file.name, !!it.ref));
        patch(it.key, { posted: true, status: { s: "sent" } });
      }
      // Done: clear the tray.
      if (alive.current) {
        live.current.forEach((it) => it.preview?.url && URL.revokeObjectURL(it.preview.url));
        setItems([]);
      }
      batch.current = null;
      return results;
    } catch (e) {
      if (isAbortError(e) || c.signal.aborted || e instanceof AskCancelled) return undefined;
      const code = errorCode(e);
      if (e instanceof ApiError) {
        // The registration went stale (already used, or dropped): register it again on Retry.
        if ((e.fieldErrors.file_id || code === "wrong_target" || code === "upload_not_done") && current && !current.ref) {
          removeHeld(ids.get(current.key) ?? "");
          patch(current.key, { fileId: null });
        }
        if (e.status === 403 && e.message === FILE_COPY.off) rememberSharingOff();
      }
      let failed = sendFailure(e instanceof NoRoom ? { noRoom: true } : e instanceof ApiError ? { status: e.status, message: e.message } : null);
      if (code === "files_need_pc" && e instanceof DriveApiError) {
        failed = { s: "failed", message: isNeedPcReason(e.reason) ? needPcText(e.reason, current?.kind) : e.message, retry: false };
      } else if (code === "file_ref_not_drive" || code === "drive_disconnected" || code === "drive_broken") {
        failed = { s: "failed", message: e instanceof ApiError ? e.message : DRIVE_FAILED, retry: false };
      } else if (e instanceof DriveSendFailed) {
        failed = { s: "failed", message: DRIVE_FAILED, retry: true };
      }
      if (current) patch(current.key, { status: failed });
      return undefined;
    } finally {
      if (ctrl.current === c) ctrl.current = null;
      if (alive.current) setBusy(false);
    }
  };

  const blocksSend = items.some((it) => it.status.s === "failed" && !it.status.retry);
  const canRetry = items.some((it) => it.status.s === "failed" && it.status.retry);
  // Member web (U8, DR7): files go only through the company's Drive; a private chat / private task takes Drive picks only.
  const privatePlace = !!target && (target.kind === "direct" || (target.kind === "task" && !!target.private) || (target.kind === "new_task" && target.personal));
  const driveOn = !!target && !!drive?.connected;
  const localOn = member ? driveOn && !privatePlace : true;
  const localOff = !member || localOn ? null : !driveOn ? MENU_COPY.driveOff : forTask ? MENU_COPY.privateTaskOff : MENU_COPY.privateOff;
  return {
    items,
    notes,
    has: items.length > 0,
    busy,
    blocksSend,
    canRetry,
    maxBytes: member ? (config?.max_bytes ?? fileMaxBytes()) : fileMaxBytes(),
    add,
    remove,
    send,
    route,
    forTask,
    maxFiles,
    driveOn,
    localOn,
    localOff,
    localHint: member && localOn ? MENU_COPY.memberComputer(options.company ?? "") : null,
    addRefs,
    picker,
    openPicker,
    closePicker,
    ask,
    answerAsk,
  };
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

/**
 * Register once; when the server answers `store_choice_required` (its rules changed since the sheet was read), ask
 * and register again with the answer.
 */
async function registerOnce<R>(run: (store?: "drive" | "pc" | null) => Promise<R>, askAgain?: () => Promise<"drive" | "pc" | null>): Promise<R> {
  try {
    return await run();
  } catch (e) {
    if (errorCode(e) !== "store_choice_required" || !askAgain) throw e;
    const picked = await askAgain();
    if (!picked) throw new AskCancelled();
    return run(picked);
  }
}

/** Dragged files or a pasted picture. */
function filesOfTransfer(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  if (dt.files && dt.files.length) return Array.from(dt.files);
  const out: File[] = [];
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind === "file") {
      const f = item.getAsFile();
      if (f) out.push(f);
    }
  }
  return out;
}

/** Drop files onto the composer, or paste a picture into the message box (when sharing is on). */
export function dropProps(attach: Attach, on: boolean) {
  return {
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (!on || attach.busy || !Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      if (!on || attach.busy) return;
      const files = filesOfTransfer(e.dataTransfer);
      if (!files.length) return;
      e.preventDefault();
      attach.add(files);
    },
  };
}

export function pasteFile(attach: Attach, on: boolean) {
  return (e: ClipboardEvent<HTMLElement>) => {
    if (!on || attach.busy) return;
    const files = filesOfTransfer(e.clipboardData);
    // Only a real file: pasted text stays text.
    if (!files.length || !e.clipboardData.types.includes("Files")) return;
    e.preventDefault();
    attach.add(files.map((f) => (f.name ? f : new File([f], `Pasted image.${(f.type.split("/")[1] ?? "png").replace("jpeg", "jpg")}`, { type: f.type }))));
  };
}
