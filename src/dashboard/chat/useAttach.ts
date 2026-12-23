import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { ApiError, checkPicks, FILE_COPY, isAbortError, kindOf, MAX_FILES, patchChatFile, registerChatFile, tileView, type FileKind, type PickNote, type TileStatus, type TileView } from "../../lib/api";
import { addHeld, askPersist, browserId, dropHeldFile, holdFile, newBatchId, NoRoom, opfsSupported, removeHeld, sha256Of } from "./fileHold";
import { makePreview, type LocalPreview } from "./filePreview";
import { fileMaxBytes, rememberSharingOff } from "./fileSharing";
import type { ChatFile } from "../../lib/chatFileModel";
import { MENU_COPY, refKind, type DriveTarget } from "../../lib/driveModel";
import { DriveApiError, errorCode, registerDriveFile, type FileRoute } from "../../lib/api/driveFiles";
import { startUpload, useFilesConfig } from "./driveStore";
import { DRIVE_FAILED, runSend, type ErrorFacts, type ItemPatch, type SendItem } from "./attachSend";
import { newClientRef } from "../../member/chatLines";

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

export { DRIVE_FAILED };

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
  /** v1.8 member Drive path: the bytes reached Google (a Retry before that resumes the same registration). */
  uploaded: boolean;
  /** One `client_ref` per file, reused on every retry of its line (core C49 de-duplicates it). */
  clientRef: string;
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
  send: <T>(post: (fileId: string, caption: string, last: boolean, name: string, ref: boolean, clientRef: string) => Promise<T>, opts: { caption: string; chat: string }) => Promise<T[] | undefined>;
  /** Empty the tray, close the picker and the ask sheet (the chat changed: nothing picked for one chat goes to another). */
  clear: () => void;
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

  /** Bumped by `clear`: a send still running for the old chat stops touching the tray. */
  const generation = useRef(0);
  const patch = useCallback((key: string, change: Partial<Pick<TrayItem, "preview" | "status" | "fileId" | "posted" | "uploaded">>) => {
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
        return { key: `f${++seq}`, file, kind: kindOf(file.name, file.type), preview: null, status, view: tileView(status, file.size), fileId: null, posted: false, ref: null, uploaded: false, clientRef: newClientRef() };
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
        return { key: `f${++seq}`, file: new File([], f.name, { type: f.mime }), kind, preview: null, status, view: tileView(status, f.size), fileId: f.id, posted: false, ref: f, uploaded: true, clientRef: newClientRef() };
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

  const clear = useCallback(() => {
    generation.current += 1;
    asking.current?.(null);
    asking.current = null;
    setAsk(null);
    setPicker(null);
    for (const it of live.current) {
      if (it.preview?.url) URL.revokeObjectURL(it.preview.url);
      // Registered here but never posted: forget it (the server drops unattached files itself).
      if (it.fileId && !it.posted && !it.ref) removeHeld(it.fileId);
    }
    live.current = [];
    setItems([]);
    setNotes([]);
    batch.current = null;
  }, []);

  const send = async <T,>(post: (fileId: string, caption: string, last: boolean, name: string, ref: boolean, clientRef: string) => Promise<T>, { caption, chat }: { caption: string; chat: string }): Promise<T[] | undefined> => {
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
    const gen = generation.current;
    const mine = () => generation.current === gen;
    setBusy(true);
    setNotes([]);
    // One batch for everything in the tray (a Retry after a partial send keeps it).
    const together = live.current.length > 1;
    if (together && !batch.current) batch.current = newBatchId();
    const batchId = together ? (batch.current ?? undefined) : undefined;
    const byKey = new Map(list.map((it) => [it.key, it]));
    const fileOf = (it: SendItem) => byKey.get(it.key)?.file as File;
    const previewOf = async (it: SendItem) => byKey.get(it.key)?.preview ?? (await making.current.get(it.key)) ?? null;
    const items: SendItem[] = list.map((it) => ({ key: it.key, name: it.file.name, size: it.file.size, mime: it.file.type || "application/octet-stream", kind: it.kind, fileId: it.fileId, posted: it.posted, ref: it.ref, uploaded: it.uploaded, clientRef: it.clientRef }));
    try {
      const results = await runSend<T>(items, {
        member,
        target,
        drive: viaDrive ? drive : null,
        caption,
        batchId,
        patch: (key, change: ItemPatch) => {
          if (mine()) patch(key, change);
        },
        askWhere,
        registerMember: async (it) => {
          const preview = await previewOf(it);
          const reg = await registerDriveFile(
            "member",
            { name: it.name, size: it.size, mime: it.mime, thumb_b64: preview?.b64, width: preview?.width, height: preview?.height, duration_s: preview?.duration_s, batch_id: batchId, target: target as DriveTarget },
            c.signal,
          );
          return { fileId: reg.file.id, upload: reg.upload };
        },
        uploadMember: async (it, fileId, session, onProgress) => (await startUpload("member", fileId, fileOf(it), session, { signal: c.signal, onProgress })).s === "done",
        hold: (it, onProgress) => holdFile(fileOf(it), { signal: c.signal, onProgress }),
        registerOwner: async (it, localRef, store, drivePath) => {
          const preview = await previewOf(it);
          const base = {
            name: it.name,
            size: it.size,
            mime: it.mime,
            local_ref: localRef,
            thumb_b64: preview?.b64,
            width: preview?.width,
            height: preview?.height,
            duration_s: preview?.duration_s,
            batch_id: batchId,
            browser_id: browserId(),
          };
          if (drivePath && target) {
            const reg = await registerDriveFile("owner", { ...base, target, store_choice: store }, c.signal);
            return { fileId: reg.file.id, upload: reg.upload };
          }
          const made = await registerChatFile(base, c.signal);
          return { fileId: made.id, upload: null };
        },
        uploadOwner: (it, fileId, session) => void startUpload("owner", fileId, fileOf(it), session),
        dropHold: (localRef) => void dropHeldFile(localRef),
        kept: (it, fileId, localRef) => {
          const file = fileOf(it);
          addHeld({ id: fileId, ref: localRef, name: it.name, size: it.size, mime: file.type, kind: it.kind, at: Date.now(), chat });
          // The hash follows when it is ready (small files only).
          void sha256Of(file).then((sha) => {
            if (sha) void patchChatFile(fileId, { sha256: sha }).catch(() => undefined);
          });
        },
        forget: (fileId) => removeHeld(fileId),
        post,
        facts: (e) => errorFacts(e, c.signal),
        onSharingOff: rememberSharingOff,
      });
      if (results && mine()) {
        // Done: clear the tray.
        if (alive.current) {
          live.current.forEach((it) => it.preview?.url && URL.revokeObjectURL(it.preview.url));
          setItems([]);
        }
        batch.current = null;
      }
      return results;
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
    clear,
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

/** The facts `runSend` needs off an error (the API's own classes). */
function errorFacts(e: unknown, signal: AbortSignal): ErrorFacts {
  const api = e instanceof ApiError;
  return {
    aborted: isAbortError(e) || signal.aborted,
    api,
    status: api ? e.status : 0,
    message: api ? e.message : "",
    code: errorCode(e),
    reason: e instanceof DriveApiError ? e.reason : "",
    fileIdField: api && !!e.fieldErrors.file_id,
    noRoom: e instanceof NoRoom,
  };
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
