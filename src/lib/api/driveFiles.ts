/**
 * v1.8 Drive file calls (spec §3.5, §3.6, §3.8, §3.9.5) for the two browser routes:
 *   owner  `/api/chat/files/`         (`Authorization: Token`, `?browser_id=` on GET; drive-jobs)
 *   member `/api/member/chat/files/`  (`Authorization: Member`, through memberRequest)
 *
 * - GET  {P}                         rules (`drive` block; none = old backend → v1.7 exactly)
 * - POST {P}                         register with `target` / `store_choice` / `voice_note` → FileJSON + `upload`
 * - POST {P}<uuid>/drive/session/    a new session (409 already_on_drive / drive_not_connected / too_many_tries)
 * - POST {P}<uuid>/drive/done/       {drive_file_id} → FileJSON (400 drive_file_mismatch)
 * - POST {P}<uuid>/drive/failed/     {reason}
 * - GET  {P}search/?q=&kind=&limit=  picker rows
 * - GET  /api/chat/files/drive-jobs/?browser_id=   owner move jobs
 * Errors carry the server's `code` (DriveApiError) so the composer can tell `store_choice_required` and
 * `files_need_pc` apart from a plain failure.
 */
import { getToken, clearToken } from "../session";
import { APP_VERSION, webAppHeader } from "../appVersion";
import { normaliseFile, type ChatFile } from "../chatFileModel";
import { parseFilesConfig, parseSearch, targetBody, type DriveTarget, type FilesConfig, type SearchRow } from "../driveModel";
import { chunkSize, type FailReason, type Session } from "../driveUpload";
import { isOldBackend } from "../driveRuntime";
import { ApiError, ERROR_COPY, toMessages, type ApiErrorKind } from "./errors";
import { API_BASE } from "./http";
import { memberRequest, MemberApiError } from "./member";

export type FileRoute = "owner" | "member";

export class DriveApiError extends ApiError {
  readonly code: string;
  readonly reason: string;
  constructor(kind: ApiErrorKind, status: number, message: string, code: string, reason = "", fieldErrors: Record<string, string[]> = {}) {
    super(kind, status, message, fieldErrors);
    this.name = "DriveApiError";
    this.code = code;
    this.reason = reason;
  }
}

/** The server's `code` on any API error ("" when none). */
export function errorCode(error: unknown): string {
  if (error instanceof DriveApiError || error instanceof MemberApiError) return error.code;
  if (error instanceof ApiError) return error.fieldErrors.code?.[0] ?? "";
  return "";
}

const TIMEOUT_MS = 20_000;
const OWNER = "/api/chat/files/";
const MEMBER = "/api/member/chat/files/";

function kindFor(status: number): ApiErrorKind {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404 || status === 410) return "not_found";
  if (status === 400 || status === 409 || status === 413) return "validation";
  if (status === 429) return "rate_limited";
  return "server";
}

function str(o: unknown, k: string): string {
  const v = o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined;
  return typeof v === "string" ? v : "";
}

async function ownerCall<T>(path: string, { method = "GET", body, query, signal }: { method?: string; body?: unknown; query?: Record<string, string | number | undefined>; signal?: AbortSignal } = {}): Promise<T> {
  const token = getToken();
  if (!token) throw new DriveApiError("unauthorized", 401, ERROR_COPY.unauthorized, "signed_out");
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== "") params.set(k, String(v));
  const qs = params.toString();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const forward = () => ctrl.abort();
  signal?.addEventListener("abort", forward, { once: true });
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}${qs ? `?${qs}` : ""}`, {
      method,
      headers: {
        Authorization: `Token ${token}`,
        Accept: "application/json",
        "X-Zinwe-App": webAppHeader(APP_VERSION),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "omit",
      signal: ctrl.signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new DriveApiError("network", 0, ERROR_COPY.network, "network");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", forward);
  }
  let parsed: unknown = null;
  try {
    const text = await response.text();
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (response.ok) return parsed as T;
  const kind = kindFor(response.status);
  if (kind === "unauthorized" && getToken() === token) clearToken();
  const fieldErrors: Record<string, string[]> = {};
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    for (const [k, v] of Object.entries(parsed)) {
      if (k === "code" || k === "detail" || k === "reason" || k === "choices") continue;
      const m = toMessages(v);
      if (m.length) fieldErrors[k] = m;
    }
  }
  const message = str(parsed, "detail") || Object.values(fieldErrors)[0]?.[0] || ERROR_COPY[kind];
  throw new DriveApiError(kind, response.status, message, str(parsed, "code"), str(parsed, "reason"), fieldErrors);
}

async function call<T>(route: FileRoute, tail: string, opts: { method?: "GET" | "POST"; body?: unknown; query?: Record<string, string | number | undefined>; signal?: AbortSignal } = {}): Promise<T> {
  if (route === "owner") return ownerCall<T>(`${OWNER}${tail}`, opts);
  try {
    return await memberRequest<T>(`${MEMBER}${tail}`, opts);
  } catch (e) {
    if (e instanceof MemberApiError) {
      // A member 403 `files_need_pc` carries its reason; keep it.
      throw new DriveApiError(e.kind, e.status, e.message, e.code, "", e.fieldErrors);
    }
    throw e;
  }
}

const idTail = (id: string, tail: string) => `${encodeURIComponent(id)}/${tail}`;

/**
 * GET {P}. A server that has no such route (403 / 404 / 405: an old backend) reads as "no Drive": v1.7 behaviour.
 * Anything else (offline, a timeout, 5xx, 429, 401) throws, so the caller keeps no answer and asks again later
 * instead of pinning v1.7 mode for the whole session.
 */
export async function getFilesConfig(route: FileRoute, browserId?: string, signal?: AbortSignal): Promise<FilesConfig> {
  try {
    return parseFilesConfig(await call(route, "", { query: route === "owner" ? { browser_id: browserId } : undefined, signal }));
  } catch (e) {
    if (!signal?.aborted && e instanceof ApiError && isOldBackend(e.status)) return parseFilesConfig(null);
    throw e;
  }
}

export interface DriveRegisterInput {
  name: string;
  size: number;
  mime: string;
  local_ref?: string;
  thumb_b64?: string;
  width?: number;
  height?: number;
  duration_s?: number;
  batch_id?: string;
  browser_id?: string;
  voice_note?: boolean;
  target: DriveTarget;
  store_choice?: "drive" | "pc" | null;
}

export interface Registered {
  file: ChatFile;
  /** Present when this caller must send the bytes to Google now. */
  upload: (Session & { expires_at: string | null }) | null;
}

function sessionOf(raw: unknown): (Session & { expires_at: string | null }) | null {
  const url = str(raw, "session_url");
  if (!/^https:\/\//.test(url)) return null;
  const n = Number((raw as Record<string, unknown>).chunk_bytes);
  return { session_url: url, chunk_bytes: chunkSize(n), expires_at: str(raw, "expires_at") || null };
}

/** POST {P} with a `target` (v1.8). The 201 may carry `upload` (§3.6). */
export async function registerDriveFile(route: FileRoute, input: DriveRegisterInput, signal?: AbortSignal): Promise<Registered> {
  const body: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (k === "target") continue;
    if (v !== undefined && v !== "" && v !== null) body[k] = v;
  }
  body.target = targetBody(input.target);
  const raw = await call<Record<string, unknown>>(route, "", { method: "POST", body, signal });
  const file = normaliseFile(raw);
  if (!file) throw new DriveApiError("server", 500, ERROR_COPY.server, "");
  return { file, upload: sessionOf(raw?.upload) };
}

export async function newDriveSession(route: FileRoute, id: string, signal?: AbortSignal): Promise<Session> {
  const s = sessionOf(await call(route, idTail(id, "drive/session/"), { method: "POST", signal }));
  if (!s) throw new DriveApiError("server", 500, ERROR_COPY.server, "");
  return s;
}

export async function driveDone(route: FileRoute, id: string, driveFileId: string, signal?: AbortSignal): Promise<ChatFile | null> {
  return normaliseFile(await call(route, idTail(id, "drive/done/"), { method: "POST", body: { drive_file_id: driveFileId }, signal }));
}

export async function driveFailed(route: FileRoute, id: string, reason: FailReason): Promise<void> {
  try {
    await call(route, idTail(id, "drive/failed/"), { method: "POST", body: { reason } });
  } catch {
    // Best effort: the hourly reconcile job marks it failed anyway.
  }
}

/** GET {P}search/ (≤ 50 rows). `forTask` drops videos (L38). */
export async function searchDriveFiles(route: FileRoute, { q, kind, limit = 30, forTask = false, signal }: { q: string; kind: string; limit?: number; forTask?: boolean; signal?: AbortSignal }): Promise<SearchRow[]> {
  const raw = await call(route, "search/", { query: { q: q.trim() || undefined, kind: kind || undefined, limit: Math.min(50, limit) }, signal });
  return parseSearch(raw, forTask);
}

/** GET /api/chat/files/drive-jobs/?browser_id= (owner) → the files this browser should move to Drive. */
export async function listDriveJobs(browserId: string, signal?: AbortSignal): Promise<string[]> {
  const raw = await ownerCall<{ jobs?: unknown }>(`${OWNER}drive-jobs/`, { query: { browser_id: browserId }, signal });
  return Array.isArray(raw?.jobs) ? raw.jobs.filter((j): j is string => typeof j === "string" && !!j) : [];
}
