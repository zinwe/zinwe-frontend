/**
 * BE-05 / FILE-04 (U4, U7): the browser's Drive state, shared by every composer, card and task row.
 *
 * - config:   `GET {P}` per route (`createConfigCache`): only a real answer is kept, a failed read is asked again on
 *             the next use (with back-off while a composer stays open); forced refetches are coalesced and never go
 *             back to a lower rules version; `drive.changed` refetches the owner's, focus refetches the member's;
 *             sign-out (token change) forgets both, with the G3 states and this browser's uploads.
 * - uploads:  uploads this browser runs, one per file (`createOnce`, taken before the first await): upload →
 *             `drive/done/` retried until it gets through (never `drive/failed/` once Google holds the bytes) →
 *             `drive/failed/` only when the bytes never got there. Each file's session and next byte stay in memory
 *             (`progresses`), so Try again / a member Retry resumes the same session. One tab per file
 *             (`navigator.locks`). While one runs, leaving the page asks first.
 * - resume:   on load the owner shell restarts this browser's own files still `uploading` (a reload or a closed tab
 *             mid-upload) from the OPFS copy with a new session, and runs the waiting move jobs.
 * - states:   G3 file states by file id; a card (and each file of a batch) shows the newer of its line's file and the
 *             held one (`state_at`).
 */
import { useEffect, useSyncExternalStore } from "react";
import type { ChatFile } from "../../lib/chatFileModel";
import { driveChangedOf, driveJobFor, fileStateOfEvent, needsRefetch, newerFile, type FilesConfig } from "../../lib/driveModel";
import { browserPaused, browserReady, fetchPut, newProgress, uploadToSession, type Session, type UploadProgress } from "../../lib/driveUpload";
import { codeOf, createConfigCache, createOnce, runUpload, type UploadOutcome } from "../../lib/driveRuntime";
import { driveDone, driveFailed, getFilesConfig, listDriveJobs, newDriveSession, type FileRoute } from "../../lib/api/driveFiles";
import { browserHolder, listSharedFiles } from "../../lib/api/chatFiles";
import { getToken, subscribeToken } from "../../lib/session";
import { getMemberToken, subscribeMemberToken } from "../../lib/memberSession";
import { browserId, findHeld, heldBlob, heldOwner } from "./fileHold";
import { subscribeNotes } from "../live/hub";

type Fn = () => void;

function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<Fn>();
  return {
    get: () => value,
    set: (next: T) => {
      value = next;
      for (const l of [...listeners]) l();
    },
    sub: (fn: Fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

const realSleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

// ---- config ----

const configs = createConfigCache<FileRoute>((route) => getFilesConfig(route, route === "owner" ? browserId() : undefined));
const configSub = { owner: (fn: Fn) => configs.subscribe("owner", fn), member: (fn: Fn) => configs.subscribe("member", fn) };
const configGet = { owner: () => configs.get("owner"), member: () => configs.get("member") };

/** The route's `GET {P}`; rejects when the server didn't answer (nothing is kept: the next use asks again). */
export function loadConfig(route: FileRoute, force = false): Promise<FilesConfig> {
  return configs.load(route, force);
}

/** Sign-out: forget what was read for that route (an answer still on its way is dropped). */
export function resetConfig(route: FileRoute): void {
  configs.reset(route);
}

const MEMBER_STALE_MS = 60_000;

/**
 * The route's `GET {P}` (null while it loads, or while the server can't be reached). `enabled` false = never read
 * (the composer has no files). A failed read is tried again at 5 s, 15 s, 45 s… while the composer is open; the
 * member's is read again on focus when older than a minute (members get no `drive.changed`).
 */
export function useFilesConfig(route: FileRoute, enabled = true): FilesConfig | null {
  const value = useSyncExternalStore(configSub[route], configGet[route], configGet[route]);
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let wait = 5000;
    let alive = true;
    const attempt = (force: boolean) => {
      configs.load(route, force).catch(() => {
        if (!alive) return;
        timer = setTimeout(() => attempt(false), wait);
        wait = Math.min(wait * 3, 120_000);
      });
    };
    attempt(false);
    const onFocus = () => {
      if (route !== "member" || document.visibilityState === "hidden") return;
      if (Date.now() - configs.loadedAt(route) > MEMBER_STALE_MS) attempt(true);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [route, enabled]);
  return value;
}

/** A live event: `drive.changed` refetches the owner's rules when they changed. */
export function onDriveEvent(type: string, data: unknown): void {
  const changed = driveChangedOf(type, data);
  if (changed && needsRefetch(configs.get("owner"), changed)) void loadConfig("owner", true).catch(() => undefined);
  const file = fileStateOfEvent(type, data);
  if (file) putFileState(file);
  const job = driveJobFor(type, data, browserHolder(heldOwner(), browserId()));
  if (job) void runMoveJob(job);
}

// ---- names for the state lines ("Kitecrest Digital's Google Drive", "Stopped by Ananya (you)") ----

const names = store<{ company: string; owner: string }>({ company: "", owner: "" });

export function setDriveNames(company: string, owner: string): void {
  const have = names.get();
  if (have.company !== company || have.owner !== owner) names.set({ company, owner });
}

export function useDriveNames(): { company: string; owner: string } {
  return useSyncExternalStore(names.sub, names.get, names.get);
}

// ---- G3 file states ----

const states = store<ReadonlyMap<string, ChatFile>>(new Map());

export function putFileState(file: ChatFile): void {
  const map = states.get();
  const next = newerFile(map.get(file.id) ?? null, file);
  if (next === map.get(file.id)) return;
  const copy = new Map(map);
  copy.set(file.id, next as ChatFile);
  states.set(copy);
}

/** The newest state of a card's file: its line's copy, or a G3 event's when that is newer by `state_at`. */
export function useFileState(file: ChatFile): ChatFile;
export function useFileState(file: ChatFile | null | undefined): ChatFile | null;
export function useFileState(file: ChatFile | null | undefined): ChatFile | null {
  const map = useSyncExternalStore(states.sub, states.get, states.get);
  if (!file) return null;
  const held = map.get(file.id);
  return held ? (newerFile(file, held) ?? file) : file;
}

/** The same for every file of a batch (a stopped or failed file inside a grid shows as such without a reload). */
export function useFileStates(files: readonly ChatFile[] | null | undefined): ChatFile[] {
  const map = useSyncExternalStore(states.sub, states.get, states.get);
  return (files ?? []).map((f) => {
    const held = map.get(f.id);
    return held ? (newerFile(f, held) ?? f) : f;
  });
}

// ---- uploads ----

export type UploadState =
  | { s: "uploading"; progress: number }
  /** `retry`: Try again can run it here (the bytes are still in this browser, or only done is owed). */
  | { s: "failed"; reason: string; retry: boolean }
  | { s: "done" };

const uploads = store<ReadonlyMap<string, UploadState>>(new Map());

function setUpload(id: string, st: UploadState | null): void {
  const copy = new Map(uploads.get());
  if (st) copy.set(id, st);
  else copy.delete(id);
  uploads.set(copy);
}

/** This browser's own upload of a file: progress 0…1 while it runs; null when none runs here. */
export function useUpload(id: string | null | undefined): UploadState | null {
  const map = useSyncExternalStore(uploads.sub, uploads.get, uploads.get);
  return id ? (map.get(id) ?? null) : null;
}

const once = createOnce<UploadOutcome>();
/** Each file's Google session and next byte, in memory only (never stored, never logged). */
const progresses = new Map<string, UploadProgress>();
/** Google holds the file; only `drive/done/` is owed. */
const owedDone = new Map<string, { route: FileRoute; driveId: string }>();

/** Run `fn` only in the one tab that holds this file's lock; another tab already uploading it → "busy". */
async function exclusive(id: string, fn: () => Promise<UploadOutcome>): Promise<UploadOutcome | "busy"> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks?.request) return fn();
  return locks.request(`zinwe-drive-upload-${id}`, { ifAvailable: true }, (lock) => (lock ? fn() : ("busy" as const)));
}

let unloadGuard = false;
function guardUnload(): void {
  if (unloadGuard || typeof window === "undefined") return;
  unloadGuard = true;
  window.addEventListener("beforeunload", (e) => {
    if (!once.size()) return;
    // An upload to Drive is running here: ask before the page goes (the browser shows its own words).
    e.preventDefault();
    e.returnValue = "";
  });
}

export interface StartOptions {
  signal?: AbortSignal;
  onProgress?: (p: number) => void;
}

/**
 * Upload a file to Drive and tell the server. `session` = the one the register call opened; null = go on with the
 * session kept here (Try again / Retry), or ask the server for a new one (`drive/session/`, the registrant may).
 * `blob` may be a getter (a move job reads the OPFS copy inside the run). One run per file id at a time: a second
 * call joins the first.
 */
export function startUpload(route: FileRoute, id: string, blob: Blob | (() => Promise<Blob | null>), session: Session | null, opts: StartOptions = {}): Promise<UploadOutcome> {
  guardUnload();
  return once.run(id, async () => {
    const outcome = await exclusive(id, () => uploadRun(route, id, blob, session, opts));
    // Another tab of this browser is uploading it: nothing to do here.
    return outcome === "busy" ? { s: "failed", reason: "other" } : outcome;
  });
}

async function uploadRun(route: FileRoute, id: string, blob: Blob | (() => Promise<Blob | null>), session: Session | null, opts: StartOptions): Promise<UploadOutcome> {
  setUpload(id, { s: "uploading", progress: 0 });
  const owed = owedDone.get(id);
  let progress = progresses.get(id) ?? null;
  let resume = false;
  try {
    if (!owed) {
      if (session) {
        progress = newProgress(session);
        progresses.set(id, progress);
      } else if (progress) {
        resume = true;
      } else {
        progress = newProgress(await newDriveSession(route, id));
        progresses.set(id, progress);
      }
    }
  } catch (e) {
    if (codeOf(e) === "already_on_drive") return settle(route, id, { s: "done", file: null });
    return settle(route, id, { s: "failed", reason: "other" }, true);
  }
  const bytes = typeof blob === "function" ? await blob().catch(() => null) : blob;
  if (!bytes && !owed) return settle(route, id, { s: "failed", reason: "other" }, false);
  let shown = -1;
  const keep = progress as UploadProgress;
  const outcome = await runUpload(
    {
      upload: () =>
        uploadToSession(bytes as Blob, keep.session, {
          put: fetchPut,
          progress: keep,
          resume,
          newSession: () => newDriveSession(route, id),
          signal: opts.signal,
          paused: browserPaused,
          waitReady: browserReady,
          onProgress: (sent, size) => {
            const p = size ? sent / size : 1;
            const pct = Math.floor(p * 100);
            if (pct === shown) return;
            shown = pct;
            setUpload(id, { s: "uploading", progress: p });
            opts.onProgress?.(p);
          },
        }),
      done: (driveId) => driveDone(route, id, driveId),
      failed: (reason) => void driveFailed(route, id, reason),
      sleep: realSleep,
      signal: opts.signal,
    },
    owed?.driveId ?? null,
  );
  return settle(route, id, outcome, !!bytes);
}

function settle(route: FileRoute, id: string, outcome: UploadOutcome, canRetry = false): UploadOutcome {
  if (outcome.s === "done") {
    progresses.delete(id);
    owedDone.delete(id);
    setUpload(id, null);
    if (outcome.file) putFileState(outcome.file);
  } else if (outcome.s === "unsettled") {
    // Google has it; the row stays `uploading` (the reconcile job finds it). Try again repeats only done.
    owedDone.set(id, { route, driveId: outcome.driveId });
    setUpload(id, { s: "failed", reason: "done", retry: true });
  } else {
    // A network failure resumes the same session on Try again; anything else starts a new one.
    if (outcome.reason !== "network") progresses.delete(id);
    setUpload(id, { s: "failed", reason: outcome.reason, retry: canRetry && outcome.reason !== "cancelled" });
  }
  return outcome;
}

/** Try again on an owner card: resumes the kept session, repeats an owed done, or uploads the OPFS copy anew. */
export function retryUpload(id: string): Promise<UploadOutcome> | null {
  const owed = owedDone.get(id);
  if (owed) return startUpload(owed.route, id, new Blob([]), null);
  const held = findHeld(id);
  if (!held) return null;
  return startUpload("owner", id, () => heldBlob(held.ref), null);
}

// ---- owner move jobs (§3.9.5) and uploads cut off by a reload ----

/** One job: the file this browser keeps goes to Drive (new session → upload → done). Duplicate events join one run. */
function runMoveJob(id: string): void {
  if (once.has(id)) return;
  const held = findHeld(id);
  if (!held) return;
  void startUpload("owner", id, () => heldBlob(held.ref), null);
}

/** This browser's own Drive uploads still `uploading` on the server (the page was reloaded or closed mid-upload). */
async function resumeCutUploads(signal: AbortSignal): Promise<void> {
  const me = browserHolder(heldOwner(), browserId());
  const shared = await listSharedFiles(signal);
  for (const row of shared) {
    if (signal.aborted) return;
    const f = row.file;
    if (row.holder !== me || f.store !== "drive" || f.drive_state !== "uploading" || once.has(f.id) || !findHeld(f.id)) continue;
    runMoveJob(f.id);
  }
}

/** Mounted once by the owner shell: live events, the waiting move jobs and the cut-off uploads on load. */
export function useDriveJobs(ownerId: number | null | undefined): void {
  useEffect(() => {
    if (ownerId == null) return;
    const ctrl = new AbortController();
    const off = subscribeNotes((note) => {
      if (note.kind === "event") onDriveEvent(note.event.type, note.event.data);
    });
    void loadConfig("owner")
      .then((cfg) => {
        if (!cfg.drive?.connected || ctrl.signal.aborted) return;
        void listDriveJobs(browserId(), ctrl.signal)
          .then((jobs) => jobs.forEach((id) => runMoveJob(id)))
          .catch(() => undefined);
        void resumeCutUploads(ctrl.signal).catch(() => undefined);
      })
      .catch(() => undefined);
    return () => {
      ctrl.abort();
      off();
    };
  }, [ownerId]);
}

// ---- sign-out ----

function forgetAll(route: FileRoute): void {
  configs.reset(route);
  states.set(new Map());
  progresses.clear();
  owedDone.clear();
  uploads.set(new Map());
}

// A token change (sign-out, another account) forgets that route's rules and this browser's file states.
let lastOwner = getToken();
let lastMember = getMemberToken();
subscribeToken((token) => {
  if (token !== lastOwner) forgetAll("owner");
  lastOwner = token;
});
subscribeMemberToken((token) => {
  if (token !== lastMember) forgetAll("member");
  lastMember = token;
});
