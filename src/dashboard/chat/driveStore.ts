/**
 * BE-05 / FILE-04 (U4, U7): the browser's Drive state, shared by every composer, card and task row.
 *
 * - config:   `GET {P}` per route, loaded once and refetched on `drive.changed` when `rules_version` grows
 * - uploads:  background uploads this browser runs (owner files go to the line at once and upload after; the card
 *             shows "Uploading to Drive n%"), each `uploadToSession` → `drive/done/`, or `drive/failed/` with a reason
 * - jobs:     owner move jobs (`drive-jobs` on load and `file.drive_job` for this browser) from the OPFS copy
 * - states:   G3 file states by file id; a card shows the newer of its line's file and the held one (`state_at`)
 */
import { useEffect, useSyncExternalStore } from "react";
import type { ChatFile } from "../../lib/chatFileModel";
import { driveChangedOf, driveJobFor, fileStateOfEvent, needsRefetch, newerFile, type FilesConfig } from "../../lib/driveModel";
import { fetchPut, uploadToSession, UploadFailed, type Session } from "../../lib/driveUpload";
import { driveDone, driveFailed, getFilesConfig, listDriveJobs, newDriveSession, type FileRoute } from "../../lib/api/driveFiles";
import { browserHolder } from "../../lib/chatFileModel";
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

// ---- config ----

const configs = { owner: store<FilesConfig | null>(null), member: store<FilesConfig | null>(null) };
const loading: Partial<Record<FileRoute, Promise<FilesConfig>>> = {};

export function loadConfig(route: FileRoute, force = false): Promise<FilesConfig> {
  const have = configs[route].get();
  if (have && !force) return Promise.resolve(have);
  if (!force && loading[route]) return loading[route] as Promise<FilesConfig>;
  const p = getFilesConfig(route, route === "owner" ? browserId() : undefined).then((cfg) => {
    configs[route].set(cfg);
    delete loading[route];
    return cfg;
  });
  loading[route] = p;
  return p;
}

/** For tests and sign-out: forget what was read. */
export function resetConfig(route: FileRoute): void {
  configs[route].set(null);
}

/** The route's `GET {P}` (null while it loads). `enabled` false = never read (the composer has no files). */
export function useFilesConfig(route: FileRoute, enabled = true): FilesConfig | null {
  const value = useSyncExternalStore(configs[route].sub, configs[route].get, configs[route].get);
  useEffect(() => {
    if (enabled) void loadConfig(route);
  }, [route, enabled]);
  return value;
}

/** A live event: `drive.changed` refetches the owner's rules when they changed. */
export function onDriveEvent(type: string, data: unknown): void {
  const changed = driveChangedOf(type, data);
  if (changed && needsRefetch(configs.owner.get(), changed)) void loadConfig("owner", true);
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

// ---- background uploads ----

export type UploadState = { s: "uploading"; progress: number } | { s: "failed"; reason: string } | { s: "done" };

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

const running = new Map<string, Promise<ChatFile | null>>();

/**
 * Upload `blob` to `session` and tell the server (done / failed). Resolves with the FileJSON after done, or null after
 * a failure (the card then says where it opens). One run per file id at a time.
 */
export function startUpload(route: FileRoute, id: string, blob: Blob, session: Session, signal?: AbortSignal, onProgress?: (p: number) => void): Promise<ChatFile | null> {
  const have = running.get(id);
  if (have) return have;
  setUpload(id, { s: "uploading", progress: 0 });
  let shown = -1;
  const run = (async () => {
    try {
      const driveId = await uploadToSession(blob, session, {
        put: fetchPut,
        newSession: () => newDriveSession(route, id),
        signal,
        onProgress: (sent, size) => {
          const p = size ? sent / size : 1;
          const pct = Math.floor(p * 100);
          if (pct === shown) return;
          shown = pct;
          setUpload(id, { s: "uploading", progress: p });
          onProgress?.(p);
        },
      });
      const done = await driveDone(route, id, driveId);
      setUpload(id, null);
      if (done) putFileState(done);
      return done;
    } catch (e) {
      const reason = e instanceof UploadFailed ? e.reason : "other";
      setUpload(id, { s: "failed", reason });
      void driveFailed(route, id, reason);
      return null;
    } finally {
      running.delete(id);
    }
  })();
  running.set(id, run);
  return run;
}

// ---- owner move jobs (§3.9.5) ----

/** One job: the file this browser keeps goes to Drive (new session → upload → done). */
async function runMoveJob(id: string): Promise<void> {
  if (running.has(id)) return;
  const held = findHeld(id);
  if (!held) return;
  try {
    const blob = await heldBlob(held.ref);
    if (!blob) return;
    const session = await newDriveSession("owner", id);
    await startUpload("owner", id, blob, session);
  } catch {
    // 409 already_on_drive / drive_not_connected: nothing to do; the next load asks again.
  }
}

/** Mounted once by the owner shell: run the waiting move jobs on load (`file.drive_job` runs the others). */
export function useDriveJobs(ownerId: number | null | undefined): void {
  useEffect(() => {
    if (ownerId == null) return;
    const ctrl = new AbortController();
    const off = subscribeNotes((note) => {
      if (note.kind === "event") onDriveEvent(note.event.type, note.event.data);
    });
    void loadConfig("owner").then((cfg) => {
      if (!cfg.drive?.connected || ctrl.signal.aborted) return;
      return listDriveJobs(browserId(), ctrl.signal)
        .then((jobs) => jobs.forEach((id) => void runMoveJob(id)))
        .catch(() => undefined);
    });
    return () => {
      ctrl.abort();
      off();
    };
  }, [ownerId]);
}
