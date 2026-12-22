/**
 * F9 (BE-03): the member web's transport, without `import.meta.env`, so `node --test` drives it with a stubbed
 * `fetch` and `localStorage` (tests/v17-member-token.test.ts). `member.ts` fills in the API base and the app header.
 *
 * Token separation (core §4.2): it sends `Authorization: Member <token>` from `memberSession.ts` only, with
 * `credentials: "omit"` (no cookie), never reads the owner's "zinwe.token" (`session.ts`), and a 401 clears only the
 * member token it sent. Errors carry the server's machine `code` (core §4.1/§4.4) as well as a plain sentence.
 *
 * Two answers are also told to the member web's frame (`subscribeMemberGate`), whichever screen made the call:
 * - 403 `consent_required` (core §4.5): the notice version changed while the tab was open; the frame shows the
 *   notice step ("We updated our terms") instead of an error on every list;
 * - 426 `update_required` (core §6, member-api M5): this tab is older than the server allows; "Reload to update".
 */
import { clearMemberToken, getMemberToken } from "../memberSession.ts";
import { ApiError, ERROR_COPY, toMessages, type ApiErrorKind } from "./errors.ts";

export const REQUEST_TIMEOUT_MS = 15_000;

export const UPDATE_COPY = "Zinwe was updated. Reload this page to keep going.";

export class MemberApiError extends ApiError {
  /** The server's `code` (invalid_code, app_access_off, consent_required, session_revoked, update_required …), or "". */
  readonly code: string;

  constructor(kind: ApiErrorKind, status: number, message: string, code: string, fieldErrors: Record<string, string[]> = {}, retryAfter: number | null = null) {
    super(kind, status, message, fieldErrors, retryAfter);
    this.name = "MemberApiError";
    this.code = code;
  }
}

export type MemberGate = "consent_required" | "update_required";
type GateListener = (gate: MemberGate) => void;
const gateListeners = new Set<GateListener>();

/** The frame listens here for a mid-session consent gate or an update gate, whichever call met it. */
export function subscribeMemberGate(listener: GateListener): () => void {
  gateListeners.add(listener);
  return () => {
    gateListeners.delete(listener);
  };
}

function tellGate(gate: MemberGate): void {
  for (const listener of gateListeners) listener(gate);
}

export interface MemberRequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  signal?: AbortSignal;
  /** Sign-in steps (S1–S3): no token yet. */
  anonymous?: boolean;
}

export interface MemberTransport {
  /** Origin of the API, no trailing slash ("" = same origin). */
  base: string;
  /** `X-Zinwe-App` value, e.g. `web/1.7.0` (core §6). Empty = not sent. */
  appHeader: string;
}

function kindFor(status: number): ApiErrorKind {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 400) return "validation";
  if (status === 429) return "rate_limited";
  return "server";
}

function str(body: unknown, key: string): string {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const v = (body as Record<string, unknown>)[key];
    if (typeof v === "string") return v;
  }
  return "";
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** The request headers for one member call (exported for the tests). */
export function memberHeaders(token: string | null, appHeader: string, hasBody: boolean): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = `Member ${token}`;
  if (appHeader) headers["X-Zinwe-App"] = appHeader;
  if (hasBody) headers["Content-Type"] = "application/json";
  return headers;
}

export async function memberCall<T>(transport: MemberTransport, path: string, options: MemberRequestOptions = {}): Promise<T> {
  const { method = "GET", body, query, signal, anonymous = false } = options;
  const token = anonymous ? null : getMemberToken();
  if (!anonymous && !token) throw new MemberApiError("unauthorized", 401, ERROR_COPY.unauthorized, "signed_out");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const forward = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", forward, { once: true });
  }
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== "") params.set(k, String(v));
  const qs = params.toString();

  let response: Response;
  try {
    response = await fetch(`${transport.base}${path}${qs ? `?${qs}` : ""}`, {
      method,
      headers: memberHeaders(token, transport.appHeader, body !== undefined),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      credentials: "omit",
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new MemberApiError("network", 0, ERROR_COPY.network, "network");
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", forward);
  }

  const parsed = await readJson(response);
  if (response.ok) return parsed as T;

  const kind = kindFor(response.status);
  const code = str(parsed, "code");
  const detail = str(parsed, "detail");
  if (kind === "unauthorized") {
    // Only the member token we sent; the owner's "zinwe.token" is never touched here.
    if (token && getMemberToken() === token) clearMemberToken();
    throw new MemberApiError(kind, response.status, detail || ERROR_COPY.unauthorized, code);
  }
  if (response.status === 426) {
    tellGate("update_required");
    throw new MemberApiError("server", 426, UPDATE_COPY, code || "update_required");
  }
  if (response.status === 403 && code === "consent_required") {
    tellGate("consent_required");
    throw new MemberApiError(kind, 403, detail || "Read the member notice and accept it to keep going.", code);
  }
  if (kind === "validation") {
    const fieldErrors: Record<string, string[]> = {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        if (k === "code") continue;
        const messages = toMessages(v);
        if (messages.length) fieldErrors[k] = messages;
      }
    }
    const first = detail || Object.values(fieldErrors)[0]?.[0];
    throw new MemberApiError(kind, response.status, first ?? ERROR_COPY.validation, code, fieldErrors);
  }
  if (kind === "rate_limited") {
    const n = Number((parsed as Record<string, unknown> | null)?.retry_after ?? response.headers.get("Retry-After"));
    throw new MemberApiError(kind, response.status, detail || ERROR_COPY.rate_limited, code, {}, Number.isFinite(n) && n > 0 ? Math.ceil(n) : null);
  }
  throw new MemberApiError(kind, response.status, detail || ERROR_COPY[kind], code);
}
