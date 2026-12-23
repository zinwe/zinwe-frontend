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
  const size = blob.size;
  let session = first;
  let sessions = 1;
  let chunk = chunkSize(session.chunk_bytes);
  let at = 0;
  let fails = 0;
  let resync = false;

  const swap = async (): Promise<void> => {
    if (!opts.newSession || sessions >= maxSessions) throw new UploadFailed("other", "session_gone");
    session = await opts.newSession();
    sessions += 1;
    chunk = chunkSize(session.chunk_bytes);
    at = 0;
    resync = false;
  };

  for (;;) {
    if (aborted(signal)) throw new UploadFailed("cancelled");
    let res: PutResult;
    try {
      if (resync) {
        // Where did Google get to? (`bytes */size`, no body)
        res = await put(session.session_url, { headers: { "Content-Range": `bytes */${size}` }, body: null, signal });
      } else {
        const end = Math.min(size, at + chunk) - 1;
        res = await put(session.session_url, {
          headers: { "Content-Range": contentRange(at, end, size) },
          body: size === 0 ? null : blob.slice(at, end + 1),
          signal,
        });
      }
    } catch {
      if (aborted(signal)) throw new UploadFailed("cancelled");
      if (fails >= retries) throw new UploadFailed("network");
      await sleep(backoff(fails));
      fails += 1;
      resync = true;
      continue;
    }
    if (res.status === 200 || res.status === 201) {
      const id = driveIdOf(res.body);
      if (!id) throw new UploadFailed("other", "no_id");
      opts.onProgress?.(size, size);
      return id;
    }
    if (res.status === 308) {
      at = nextByte(res.range);
      resync = false;
      fails = 0;
      opts.onProgress?.(at, size);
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
