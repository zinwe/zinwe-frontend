/**
 * BE-05 (U4): the browser's resumable upload to a Google Drive session the server opened (spec §3.6 "Client upload").
 * The bytes go straight from this browser to Google; our server never carries them. The session URL lives in memory
 * only (never stored, never logged).
 *
 * - PUT chunks of `chunk_bytes` (a multiple of 256 KiB) with `Content-Range: bytes a-b/size`.
 * - 308 + `Range: bytes=0-n` → go on from n+1 (308 without Range = nothing kept yet).
 * - After a break: `PUT` with `Content-Range: bytes * /size` (no body) → 308 + Range → resume from there.
 * - The last chunk answers 200/201 with the Drive file JSON; its `id` goes to `drive/done/`.
 * - 404 / 410 = the session is gone: ask the server for a new one (`newSession`), at most `maxSessions` in all.
 * - 403 with a storage-quota reason = `quota`; a cancel = `cancelled`; anything else after the retries = `network`
 *   or `other`.
 * - A 308 that moves nothing forward (Google keeps refusing, or its `Range` header can't be read cross-origin) is
 *   asked once more with a `bytes * /size` status query; after `maxStalls` answers in a row that make no progress the
 *   upload fails with `other` ("no_progress") instead of re-sending the same chunk for ever.
 * - Offline or a hidden (sleeping) tab: a network error waits for `waitReady` (the browser's `online` /
 *   `visibilitychange`) without using up a retry, then resumes with a status query.
 * - `progress` (optional) is the caller's in-memory handle: the session and the next byte, kept as the upload runs, so
 *   a later Retry resumes the same session (`resume: true`) instead of starting from byte 0 on a new registration.
 *
 * Pure apart from the injected `put` (fetch in the browser, a fake in the node tests) and `sleep`.
 */

export const CHUNK_UNIT = 256 * 1024;

export interface PutResult {
  status: number;
  /** The `Range` header of a 308. */
  range: string | null;
  /** The JSON body of a 200/201 (or of an error). */
  body: unknown;
}

export type PutFn = (url: string, init: { headers: Record<string, string>; body: Blob | null; signal?: AbortSignal }) => Promise<PutResult>;

export interface Session {
  session_url: string;
  chunk_bytes: number;
}

export type FailReason = "network" | "quota" | "cancelled" | "other";

export class UploadFailed extends Error {
  readonly reason: FailReason;
  constructor(reason: FailReason, message: string = reason) {
    super(message);
    this.name = "UploadFailed";
    this.reason = reason;
  }
}

export interface UploadOptions {
  put: PutFn;
  /** A fresh session when the old one is gone (POST {P}<uuid>/drive/session/). */
  newSession?: () => Promise<Session>;
  onProgress?: (sent: number, size: number) => void;
  signal?: AbortSignal;
  /** Retries of one chunk on a network error or 5xx / 429, with back-off. */
  retries?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Sessions in all, the first included (server cap: 5). */
  maxSessions?: number;
  /** 308 answers in a row that make no progress before the upload gives up (`other`). */
  maxStalls?: number;
  /** True while the browser is offline or the tab is hidden: a network error then waits instead of retrying. */
  paused?: () => boolean;
  /** Resolves when the browser is back (online and visible); rejects on abort. */
  waitReady?: (signal?: AbortSignal) => Promise<void>;
  /** The caller's in-memory handle (session + next byte), updated as the upload runs; never stored. */
  progress?: UploadProgress;
  /** Start with a status query (a Retry of an upload that already sent bytes to this session). */
  resume?: boolean;
}

/** Where an upload got to: kept in memory only, so a Retry resumes the same Google session. */
export interface UploadProgress {
  session: Session;
  sessions: number;
  at: number;
}

export function newProgress(session: Session): UploadProgress {
  return { session, sessions: 1, at: 0 };
}

/** A chunk size Google accepts: a positive multiple of 256 KiB (8 MiB when the server didn't say). */
export function chunkSize(n: number | null | undefined): number {
  const v = Number(n);
  if (!Number.isFinite(v) || v < CHUNK_UNIT) return 32 * CHUNK_UNIT;
  return Math.floor(v / CHUNK_UNIT) * CHUNK_UNIT;
}

/** `Range: bytes=0-524287` → 524288 (the next byte to send). null / unreadable → 0. */
export function nextByte(range: string | null | undefined): number {
  const m = /bytes=(\d+)-(\d+)/.exec(range ?? "");
  return m ? Number(m[2]) + 1 : 0;
}

export function contentRange(start: number, end: number, size: number): string {
  return size === 0 ? "bytes */0" : `bytes ${start}-${end}/${size}`;
}

/** The Drive file id of the last answer (the server re-checks it against `^[A-Za-z0-9_-]{10,128}$`). */
export function driveIdOf(body: unknown): string | null {
  const id = body && typeof body === "object" ? (body as Record<string, unknown>).id : null;
  return typeof id === "string" && /^[A-Za-z0-9_-]{10,128}$/.test(id) ? id : null;
}

function isQuota(body: unknown): boolean {
  const text = JSON.stringify(body ?? "");
  return /storageQuotaExceeded|quotaExceeded|teamDriveFileLimitExceeded/.test(text);
}

const backoff = (attempt: number) => Math.min(8000, 500 * 2 ** attempt);
const realSleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

function aborted(signal?: AbortSignal): boolean {
  return !!signal?.aborted;
}

/**
 * Send `blob` to the session; resolves with the Drive file id. Throws UploadFailed with the reason the server's
 * `drive/failed/` wants.
 */
export async function uploadToSession(blob: Blob, first: Session, opts: UploadOptions): Promise<string> {
  const { put, signal } = opts;
  const retries = opts.retries ?? 4;
  const sleep = opts.sleep ?? realSleep;
  const maxSessions = opts.maxSessions ?? 5;
  const maxStalls = opts.maxStalls ?? 3;
  const size = blob.size;
  // With a handle, its session wins over `first` (a Retry resumes where the last run stopped).
  const p: UploadProgress = opts.progress ?? newProgress(first);
  let chunk = chunkSize(p.session.chunk_bytes);
  let fails = 0;
  let stalls = 0;
  let resync = !!opts.resume && size > 0;

  const swap = async (): Promise<void> => {
    if (!opts.newSession || p.sessions >= maxSessions) throw new UploadFailed("other", "session_gone");
    p.session = await opts.newSession();
    p.sessions += 1;
    chunk = chunkSize(p.session.chunk_bytes);
    p.at = 0;
    stalls = 0;
    resync = false;
  };

  for (;;) {
    if (aborted(signal)) throw new UploadFailed("cancelled");
    const asked = resync;
    let res: PutResult;
    try {
      if (resync) {
        // Where did Google get to? (`bytes */size`, no body)
        res = await put(p.session.session_url, { headers: { "Content-Range": `bytes */${size}` }, body: null, signal });
      } else {
        const end = Math.min(size, p.at + chunk) - 1;
        res = await put(p.session.session_url, {
          headers: { "Content-Range": contentRange(p.at, end, size) },
          body: size === 0 ? null : blob.slice(p.at, end + 1),
          signal,
        });
      }
    } catch {
      if (aborted(signal)) throw new UploadFailed("cancelled");
      if (opts.paused?.() && opts.waitReady) {
        // Offline or a sleeping tab: wait for the browser to be back, without using up a retry.
        try {
          await opts.waitReady(signal);
        } catch {
          throw new UploadFailed("cancelled");
        }
        resync = true;
        continue;
      }
      if (fails >= retries) throw new UploadFailed("network");
      await sleep(backoff(fails));
      fails += 1;
      resync = true;
      continue;
    }
    if (res.status === 200 || res.status === 201) {
      const id = driveIdOf(res.body);
      if (!id) throw new UploadFailed("other", "no_id");
      p.at = size;
      opts.onProgress?.(size, size);
      return id;
    }
    if (res.status === 308) {
      const next = nextByte(res.range);
      fails = 0;
      if (asked) {
        // A status answer says where Google is; it never counts as progress or as a stall by itself, unless it
        // still shows nothing kept after a chunk went unanswered.
        if (next > p.at) stalls = 0;
        else if (stalls > 0 && (stalls += 1) >= maxStalls) throw new UploadFailed("other", "no_progress");
        p.at = Math.min(next, size);
        resync = false;
        opts.onProgress?.(p.at, size);
        continue;
      }
      if (next > p.at) {
        p.at = Math.min(next, size);
        stalls = 0;
        resync = false;
        opts.onProgress?.(p.at, size);
        continue;
      }
      // The chunk went nowhere (Google refused it, or `Range` isn't readable here): ask where Google is once,
      // and give up after `maxStalls` answers in a row without progress.
      stalls += 1;
      if (stalls >= maxStalls) throw new UploadFailed("other", "no_progress");
      resync = true;
      continue;
    }
    if (res.status === 404 || res.status === 410) {
      await swap();
      continue;
    }
    if (res.status === 403 && isQuota(res.body)) throw new UploadFailed("quota");
    if (res.status === 429 || res.status >= 500) {
      if (fails >= retries) throw new UploadFailed("network");
      await sleep(backoff(fails));
      fails += 1;
      resync = true;
      continue;
    }
    throw new UploadFailed("other", `status_${res.status}`);
  }
}

/** The browser is offline, or the tab is hidden (it may be frozen): a failed chunk waits for `browserReady`. */
export function browserPaused(): boolean {
  const nav = (globalThis as { navigator?: { onLine?: boolean } }).navigator;
  const doc = (globalThis as { document?: { visibilityState?: string } }).document;
  return nav?.onLine === false || doc?.visibilityState === "hidden";
}

/** Resolves once the browser is online and the tab visible again (rejects on abort). */
export function browserReady(signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (!browserPaused()) {
      resolve();
      return;
    }
    const w = globalThis as unknown as Window;
    const check = () => {
      if (browserPaused()) return;
      done();
      resolve();
    };
    const stop = () => {
      done();
      reject(new UploadFailed("cancelled"));
    };
    const done = () => {
      w.removeEventListener("online", check);
      w.document?.removeEventListener("visibilitychange", check);
      signal?.removeEventListener("abort", stop);
    };
    w.addEventListener("online", check);
    w.document?.addEventListener("visibilitychange", check);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/** The browser's `put`. Default redirect mode on purpose: a 308 without Location comes back as it is ("manual" would make it opaque). */
export const fetchPut: PutFn = async (url, { headers, body, signal }) => {
  const response = await fetch(url, { method: "PUT", headers, body, signal, credentials: "omit" });
  let parsed: unknown = null;
  try {
    const text = await response.text();
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: response.status, range: response.headers.get("Range"), body: parsed };
};
