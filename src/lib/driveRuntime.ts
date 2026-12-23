/**
 * BE-05 / FILE-04 (U4, U7): the parts of the browser's Drive state that decide what happens on a failure, pure so
 * node --test drives them (tests/v18-drive-b.test.ts). `dashboard/chat/driveStore.ts` wires them to fetch, OPFS and
 * React.
 *
 * - `createConfigCache`  `GET {P}` per route: only a real answer is kept (a network blip, 5xx or 429 is not, so the
 *                        next use asks again); forced refetches are coalesced (one in flight + one queued); an answer
 *                        with a lower `drive.version` never replaces a newer one; `reset` (sign-out) forgets the
 *                        config and drops any answer still on its way for the old account.
 * - `createOnce`         one run per key, taken synchronously before the first await (duplicate `file.drive_job`
 *                        events open one session, not one each).
 * - `finishUpload`       `drive/done/` once Google holds the bytes: retried with back-off (it is idempotent); never
 *                        turns into `drive/failed/`.
 * - `runUpload`          upload → done; `drive/failed/` only when the bytes never reached Google.
 */
import type { ChatFile } from "./chatFileModel.ts";
import type { FilesConfig } from "./driveModel.ts";
import { UploadFailed, type FailReason } from "./driveUpload.ts";

// ---- GET {P} cache ----

export interface ConfigCache<K extends string> {
  get(k: K): FilesConfig | null;
  /** The held config (or the in-flight answer). `force` refetches (coalesced). Rejects when the server didn't answer. */
  load(k: K, force?: boolean): Promise<FilesConfig>;
  /** Forget (sign-out): an answer still on its way for the old account is dropped. */
  reset(k: K): void;
  subscribe(k: K, fn: () => void): () => void;
  /** When the held config was read (0 = never). */
  loadedAt(k: K): number;
}

export function createConfigCache<K extends string>(fetchConfig: (k: K) => Promise<FilesConfig>, now: () => number = Date.now): ConfigCache<K> {
  const values = new Map<K, FilesConfig | null>();
  const at = new Map<K, number>();
  const gen = new Map<K, number>();
  const inflight = new Map<K, Promise<FilesConfig>>();
  const queued = new Map<K, Promise<FilesConfig>>();
  const listeners = new Map<K, Set<() => void>>();

  const emit = (k: K) => {
    for (const l of [...(listeners.get(k) ?? [])]) l();
  };
  const set = (k: K, v: FilesConfig | null) => {
    values.set(k, v);
    emit(k);
  };

  const start = (k: K): Promise<FilesConfig> => {
    const mine = gen.get(k) ?? 0;
    const p = fetchConfig(k)
      .then((cfg) => {
        if ((gen.get(k) ?? 0) !== mine) return cfg; // signed out meanwhile: never store the old account's answer
        const have = values.get(k) ?? null;
        // An older answer (a lower rules version) never replaces a newer one.
        if (have?.drive && cfg.drive && cfg.drive.version < have.drive.version) return have;
        at.set(k, now());
        set(k, cfg);
        return cfg;
      })
      .finally(() => {
        if (inflight.get(k) === p) inflight.delete(k);
      });
    inflight.set(k, p);
    return p;
  };

  return {
    get: (k) => values.get(k) ?? null,
    load(k, force = false) {
      const have = values.get(k) ?? null;
      if (have && !force) return Promise.resolve(have);
      const running = inflight.get(k);
      if (!running) return start(k);
      if (!force) return running;
      // Forced while one is in flight: one more after it, shared by every forced call meanwhile.
      const waiting = queued.get(k);
      if (waiting) return waiting;
      const next = running
        .then(
          () => undefined,
          () => undefined,
        )
        .then(() => {
          queued.delete(k);
          return start(k);
        });
      queued.set(k, next);
      return next;
    },
    reset(k) {
      gen.set(k, (gen.get(k) ?? 0) + 1);
      inflight.delete(k);
      queued.delete(k);
      at.delete(k);
      set(k, null);
    },
    subscribe(k, fn) {
      const set = listeners.get(k) ?? new Set<() => void>();
      listeners.set(k, set);
      set.add(fn);
      return () => {
        set.delete(fn);
      };
    },
    loadedAt: (k) => at.get(k) ?? 0,
  };
}

/** A `GET {P}` failure that means "this server has no Drive" (an old backend): kept as no-Drive. Anything else is not kept. */
export function isOldBackend(status: number): boolean {
  return status === 403 || status === 404 || status === 405;
}

// ---- one run per key ----

export interface Once<T> {
  has(key: string): boolean;
  /** Runs `fn` unless a run for `key` is going; the same promise for every caller meanwhile. */
  run(key: string, fn: () => Promise<T>): Promise<T>;
  size(): number;
}

export function createOnce<T>(): Once<T> {
  const going = new Map<string, Promise<T>>();
  return {
    has: (key) => going.has(key),
    run(key, fn) {
      const have = going.get(key);
      if (have) return have;
      // Taken before the first await, so a second event in the same tick joins this run.
      const p: Promise<T> = Promise.resolve()
        .then(fn)
        .finally(() => {
          if (going.get(key) === p) going.delete(key);
        });
      going.set(key, p);
      return p;
    },
    size: () => going.size,
  };
}

// ---- upload → done ----

const doneBackoff = (attempt: number) => Math.min(30_000, 1000 * 2 ** attempt);

/** A server answer that won't change on a retry (4xx other than 408 / 429). */
export function isDefinitive(error: unknown): boolean {
  const status = error && typeof error === "object" ? Number((error as { status?: unknown }).status) : NaN;
  return Number.isFinite(status) && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

export function codeOf(error: unknown): string {
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : "";
}

export type FinishResult = { s: "done"; file: ChatFile | null } | { s: "refused"; code: string } | { s: "unsettled" };

/**
 * `drive/done/` once Google holds the file. Idempotent on the server, so a network blip or 5xx is retried with
 * back-off; a 409 `already_on_drive` is success; another 4xx is a real refusal. After `tries` it stays unsettled: the
 * row is left `uploading`, where the hourly reconcile finds the Drive file.
 */
export async function finishUpload(done: () => Promise<ChatFile | null>, { sleep, tries = 5, signal }: { sleep: (ms: number) => Promise<void>; tries?: number; signal?: AbortSignal }): Promise<FinishResult> {
  for (let i = 0; ; i += 1) {
    try {
      return { s: "done", file: await done() };
    } catch (e) {
      if (codeOf(e) === "already_on_drive") return { s: "done", file: null };
      if (isDefinitive(e)) return { s: "refused", code: codeOf(e) };
      if (signal?.aborted || i + 1 >= tries) return { s: "unsettled" };
      await sleep(doneBackoff(i));
    }
  }
}

export type UploadOutcome =
  | { s: "done"; file: ChatFile | null }
  /** The bytes never reached Google (or done was refused): `drive/failed/` was sent. */
  | { s: "failed"; reason: FailReason }
  /** Google holds the file but `drive/done/` never got through: Try again only repeats done. */
  | { s: "unsettled"; driveId: string };

export interface RunDeps {
  upload: () => Promise<string>;
  done: (driveId: string) => Promise<ChatFile | null>;
  failed: (reason: FailReason) => void;
  sleep: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  doneTries?: number;
}

/** Upload, then done. `drive/failed/` only when no Drive id came back, or done refused it (never for a blip). */
export async function runUpload(deps: RunDeps, haveDriveId: string | null = null): Promise<UploadOutcome> {
  let driveId = haveDriveId;
  if (!driveId) {
    try {
      driveId = await deps.upload();
    } catch (e) {
      const reason: FailReason = e instanceof UploadFailed ? e.reason : "other";
      deps.failed(reason);
      return { s: "failed", reason };
    }
  }
  const id = driveId;
  const r = await finishUpload(() => deps.done(id), { sleep: deps.sleep, tries: deps.doneTries, signal: deps.signal });
  if (r.s === "done") return r;
  if (r.s === "unsettled") return { s: "unsettled", driveId: id };
  // drive_disconnected: the server already marked it failed; others (drive_file_mismatch …) are failures too.
  if (r.code !== "drive_disconnected") deps.failed("other");
  return { s: "failed", reason: "other" };
}
