/**
 * Browser transports for the live client (`LiveDeps`): fetch for the ticket / config / long-poll, the native
 * WebSocket, `sessionStorage` for the cursor, and window timers. It reads the browser globals only when a call runs
 * and does not import http.ts (which reads `import.meta.env`), so the node tests drive it with stubbed globals.
 * browser.ts fills in the API base from the app's settings.
 */
import { pollRequestUrl, toSocketUrl } from "./browserUrls.ts";
import type { LiveDeps, SocketLike } from "./client.ts";
import type { ConfigAnswer, HttpResult, PollAnswer, StoredCursor, TicketAnswer } from "./types.ts";

/** `sessionStorage` key: one cursor per tab (core §3.8 "Client persistence"). */
export const CURSOR_KEY = "zinwe.live.cursor";

export const TICKET_TIMEOUT_MS = 15_000;
/** The server holds a poll up to 25 s; leave room for the answer. */
export const POLL_TIMEOUT_MS = 40_000;

export interface TransportOptions {
  /** Origin of the Django API, no trailing slash; empty = same origin (the Vite proxy locally). */
  apiBase: string;
  /** `Token <key>` (owner) or `Member <token>` (member web, BE-03); `null` = signed out. */
  authHeader: () => string | null;
  /** `X-Zinwe-App` value (core §6, e.g. `web/1.7.0`). Omitted = no version check. */
  appHeader?: string;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/**
 * One HTTP call → `HttpResult`. Never throws: a network failure, a timeout or an abort is `status: 0`.
 * `credentials: "omit"`: the ticket takes the `Token` / `Member` header only, never the session cookie (core §3.1).
 */
export async function call<T>(url: string, init: RequestInit, timeoutMs: number, outer?: AbortSignal): Promise<HttpResult<T>> {
  if (outer?.aborted) return { ok: false, status: 0 };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onOuterAbort = () => controller.abort();
  outer?.addEventListener("abort", onOuterAbort);
  try {
    const response = await fetch(url, { ...init, credentials: "omit", signal: controller.signal });
    const body = await readJson(response);
    if (response.ok) return { ok: true, body: body as T };
    const result: HttpResult<T> = { ok: false, status: response.status, body };
    // 429 without a body `retry_after`: take the header (seconds).
    if (response.status === 429) {
      const inBody = body && typeof body === "object" && "retry_after" in body;
      const header = Number(response.headers.get("Retry-After"));
      if (!inBody && Number.isFinite(header) && header > 0) result.body = { ...(body && typeof body === "object" ? body : {}), retry_after: header };
    }
    return result;
  } catch {
    return { ok: false, status: 0 };
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onOuterAbort);
  }
}

export function transportDeps(options: TransportOptions): LiveDeps {
  const base = options.apiBase.replace(/\/+$/, "");
  const headers = (): Record<string, string> => {
    const h: Record<string, string> = { Accept: "application/json" };
    const auth = options.authHeader();
    if (auth) h.Authorization = auth;
    if (options.appHeader) h["X-Zinwe-App"] = options.appHeader;
    return h;
  };

  return {
    requestTicket() {
      // Signed out: answer like the server would, so the client stops instead of retrying.
      if (!options.authHeader()) return Promise.resolve({ ok: false, status: 401, body: { code: "signed_out" } });
      return call<TicketAnswer>(
        `${base}/api/live/ticket/`,
        { method: "POST", headers: { ...headers(), "Content-Type": "application/json" }, body: JSON.stringify({ client: "web" }) },
        TICKET_TIMEOUT_MS,
      );
    },
    requestConfig() {
      if (!options.authHeader()) return Promise.resolve({ ok: false, status: 401, body: { code: "signed_out" } });
      return call<ConfigAnswer>(`${base}/api/live/config/`, { method: "GET", headers: headers() }, TICKET_TIMEOUT_MS);
    },
    poll(url, ticket, after, signal) {
      // The poll carries the ticket only (core §3.11), never the account token.
      const h: Record<string, string> = { Accept: "application/json", Authorization: `Live ${ticket}` };
      return call<PollAnswer>(pollRequestUrl(url, after), { method: "GET", headers: h }, POLL_TIMEOUT_MS, signal);
    },
    openSocket(url) {
      return new WebSocket(toSocketUrl(url, window.location)) as unknown as SocketLike;
    },
    loadCursor() {
      try {
        const raw = window.sessionStorage.getItem(CURSOR_KEY);
        if (!raw) return null;
        const v = JSON.parse(raw) as Partial<StoredCursor> | null;
        return v && typeof v.subject === "string" && typeof v.cursor === "string" ? { subject: v.subject, cursor: v.cursor } : null;
      } catch {
        return null;
      }
    },
    saveCursor(value) {
      try {
        window.sessionStorage.setItem(CURSOR_KEY, JSON.stringify(value));
      } catch {
        // private mode / quota: memory only
      }
    },
    setTimer(fn, ms) {
      return setTimeout(fn, ms);
    },
    clearTimer(handle) {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
    now: () => Date.now(),
    random: () => Math.random(),
  };
}
