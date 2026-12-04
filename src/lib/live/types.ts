/**
 * Live updates channel (BE-01), client side: wire shapes from `_v2/contracts/core.md` §3.
 * Types only (no runtime code), so Node can strip them in `npm test`.
 */

/** One event as the client sees it (envelope §3.6, minus the frame's own `t` and `cursor`). */
export interface LiveEvent<D = unknown> {
  /** Outbox row id (string of digits). Dedupe key. */
  id: string;
  /** Event name from §3.7 (`chat.message.new`, `task.upsert`, …). */
  type: string;
  /** Server time the change was saved (UTC, microseconds). */
  at: string;
  data: D;
  /** R5: `data` holds only the id keys; reload the object over REST (`reloadTarget`, order.ts). */
  fetch?: boolean;
}

/** `POST /api/live/ticket/` 200 when live is on (§3.3). */
export interface TicketOn {
  enabled: true;
  transport: "ws" | "poll";
  ticket: string;
  expires_in: number;
  ws_url: string;
  poll_url: string;
  /** Newest event id now: a fresh client starts from here. */
  head: string;
  heartbeat_s: number;
  /** `o<id>` (owner) or `m<id>` (member). */
  subject: string;
}

/** `POST /api/live/ticket/` 200 when live is off (§3.3). */
export interface TicketOff {
  enabled: false;
  reason: "server_off" | "company_off" | "plan" | "no_member" | (string & {});
  recheck_s?: number;
}

export type TicketAnswer = TicketOn | TicketOff;

/** `GET /api/live/config/` (§3.1). */
export interface ConfigAnswer {
  enabled: boolean;
  transport?: "ws" | "poll";
  recheck_s?: number;
}

/** `GET /live/poll` 200 (§3.11). */
export type PollAnswer =
  | { events: Array<Omit<LiveEvent, "fetch"> & { fetch?: boolean }>; cursor: string; server_time: string; next_ticket: string; resync?: false }
  | { resync: true; reason: string; cursor: string; server_time: string; next_ticket: string };

/**
 * What a transport call returned. `status` 0 = the network failed (no answer). `body` is the parsed JSON when there
 * was one (`{code, detail, retry_after}` for errors, `{code: "update_required", min_version, …}` for 426).
 */
export type HttpResult<T> = { ok: true; body: T } | { ok: false; status: number; body?: unknown };

/** Who is typing (§3.5 `typing` frame `by`). */
export interface TypingBy {
  kind: "owner" | "member";
  member_id: number | null;
  name: string;
}

/** Server → client frames (§3.5). Unknown `t` values are ignored. */
export type ServerFrame =
  | { t: "ready"; subject: string; cursor: string | null; heartbeat_s: number; server_time: string }
  | { t: "ev"; id: string; cursor: string; type: string; at: string; data: unknown; fetch?: boolean }
  | { t: "synced"; cursor: string; replayed: number }
  | { t: "resync"; reason: string; cursor: string }
  | { t: "typing"; room: string; by: TypingBy; state: "on" | "off"; expires_in: number }
  | { t: "hb"; cursor: string; server_time: string }
  | { t: "pong"; n: number }
  | { t: "error"; code: string; detail?: string }
  | { t: "closing"; code: number; reason: string };

/** Client → server frames (§3.5). */
export type ClientFrame =
  | { op: "auth"; ticket: string; cursor: string | null; client: ClientInfo }
  | { op: "typing"; room: string; state: "on" | "off" }
  | { op: "ping"; n: number };

/** Sent in the `auth` frame (`{"app": "web", "version": "1.7.0"}`). */
export interface ClientInfo {
  app: string;
  version: string;
}

/** What the tab keeps in `sessionStorage` (§3.8 "Client persistence"). */
export interface StoredCursor {
  subject: string;
  cursor: string;
}
