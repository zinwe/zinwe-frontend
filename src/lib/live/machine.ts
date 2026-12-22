/**
 * Live channel state machine (core §2 fallback ladder, §3.3–§3.13, §7.3). Pure: `step(state, input, ctx)` returns the
 * next state and a list of effects; the driver (client.ts) runs the effects (fetch, socket, timers, storage) and
 * feeds their results back as inputs. Time and randomness come in through `ctx`, so tests are exact.
 *
 * Phases:
 *   idle → ticketing → connecting → replaying → synced          (socket path)
 *                    ↘ polling                                   (long-poll path, §3.11)
 *   waiting  = backoff before the next ticket
 *   off      = live off (ticket `enabled: false`, 4403): REST polling, recheck `GET /api/live/config/`
 *   replaced = 4409: REST polling, one new ticket when the tab becomes visible
 *   update_required (4426 / ticket or config 426), consent_required (ticket or config 403 `consent_required`),
 *   signed_out (ticket or config 401, or 403 with a session code, `isAuthCode`): stop, tell the app.
 *   Any other ticket or config 403 (`live_off`, unknown) = off: REST polling, recheck.
 */
import { maxCursor, remember } from "./ids.ts";
import type { ClientFrame, ClientInfo, ConfigAnswer, HttpResult, LiveEvent, PollAnswer, ServerFrame, StoredCursor, TicketAnswer, TypingBy } from "./types.ts";

// ---- constants (core §2, §3.10, §3.12, §3.13, §7.3) ----

/** Backoff after a drop: 1, 2, 4, 8, 16, 30 s cap (§3.10). */
export const BACKOFF_STEPS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const;
/** ±30 % jitter on every backoff (§3.10). */
export const JITTER = 0.3;
/** Backoff resets after 60 s connected (§3.10). */
export const STABLE_MS = 60_000;
/** Server heartbeat when the ticket names none (§3.10). */
export const DEFAULT_HEARTBEAT_S = 25;
/** No frame for heartbeat + 20 s (45 s at 25 s) → send `ping` (§3.10). */
export const IDLE_EXTRA_MS = 20_000;
/** No `pong` within 10 s → reconnect (§3.10). */
export const PONG_MS = 10_000;
/** Client-side guard: no `ready` within 15 s of opening → treat as a failed open (server closes 4408 at 10 s). */
export const HANDSHAKE_MS = 15_000;
/** 4403 / `GET /api/live/config/` recheck (§3.10, §3.1). */
export const RECHECK_MS = 15 * 60_000;
/** 3 failed socket opens within 2 minutes → long-poll (§2). */
export const WS_FAIL_WINDOW_MS = 2 * 60_000;
export const WS_FAILS_TO_POLL = 3;
/** While on long-poll, try the socket again every 10 minutes (§2). */
export const WS_RETRY_MS = 10 * 60_000;
/** Ticket call failed 3 times in a row → the live service counts as down: REST polling at today's intervals (§2). */
export const TICKET_FAILS_TO_REST = 3;
/** Socket down > 20 s → polls back to today's intervals (§7.3). */
export const GRACE_MS = 20_000;
/** While live is healthy the remaining REST polls stretch to a 5 min safety poll (§7.3). */
export const STRETCHED_POLL_MS = 5 * 60_000;
/** Long-poll: at least 1 s between polls of one stream (§3.11, §3.12). */
export const POLL_GAP_MS = 1_000;
/** 1012 / 1001: reconnect at once with 0–5 s jitter (§3.10). */
export const RESTART_JITTER_MS = 5_000;
/** 4429: backoff starts at 30 s (§3.13). */
export const TOO_MANY_START_MS = 30_000;
/** Server keeps one `typing on` per room per 2 s per socket (§3.12); the client drops extras itself. */
export const TYPING_ON_GAP_MS = 2_000;

// ---- state ----

export type Phase =
  | "idle"
  | "ticketing"
  | "connecting"
  | "replaying"
  | "synced"
  | "polling"
  | "waiting"
  | "off"
  | "replaced"
  | "update_required"
  | "consent_required"
  | "signed_out";

export type TimerName = "retry" | "stable" | "handshake" | "idle" | "pong" | "recheck" | "ws_retry" | "grace" | "poll_next";

const ALL_TIMERS: readonly TimerName[] = ["retry", "stable", "handshake", "idle", "pong", "recheck", "ws_retry", "grace", "poll_next"];

/** Server clock anchor (§3.8 "Time inside events"): `server` ms at local `local` ms. */
export interface ServerClock {
  server: number;
  local: number;
}

export interface LiveState {
  phase: Phase;
  /** Transport to use for the next connection: the ladder moves to `poll` after 3 failed opens (§2). */
  mode: "ws" | "poll";
  /** This socket open is the 10-minute retry from long-poll: one failure goes straight back to polling. */
  wsProbe: boolean;
  client: ClientInfo;
  subject: string | null;
  cursor: string | null;
  /** Last 500 event ids (dedupe, §3.8). */
  seen: readonly string[];
  /** Backoff step for the next drop. */
  attempt: number;
  ticketFailures: number;
  /** Local times of failed socket opens in the last 2 minutes. */
  wsFailures: readonly number[];
  /** Request / socket generations: results tagged with an old generation are ignored. */
  gen: number;
  ticketGen: number;
  configGen: number;
  sockGen: number;
  pollGen: number;
  wsTicket: string | null;
  pollTicket: string | null;
  pollUrl: string | null;
  /** Long-poll got its first answer (counts as "connected" for §7.3). */
  pollHealthy: boolean;
  lastPollAt: number;
  heartbeatMs: number;
  pingN: number;
  awaitingPong: boolean;
  clock: ServerClock | null;
  /** Local time of the last frame on the current socket (the `visible` probe, §3.10). */
  lastFrameAt: number;
  /** The server's `closing` frame, kept for the close that follows it. */
  closing: { code: number; reason: string } | null;
  /** Why live is not running (`company_off`, `replaced`, a 401 `code`, …), for the status line. */
  reason: string | null;
  /** §7.3: true while the remaining REST polls may stretch to 5 min. */
  stretch: boolean;
  /** Local time live stopped being healthy while polls were stretched (the 20 s grace runs from here). */
  downSince: number | null;
  typingAt: Readonly<Record<string, number>>;
  /** Local time before which `visible` / `wake` may not take a ticket early (a ticket 429 `retry_after`, a 4429). */
  holdUntil: number;
  /** Polling because the ticket said `transport: "poll"` (not the 3-failures ladder); a 10-minute re-ticket is armed. */
  pollByServer: boolean;
}

export function initialState(client: ClientInfo): LiveState {
  return {
    phase: "idle",
    mode: "ws",
    wsProbe: false,
    client,
    subject: null,
    cursor: null,
    seen: [],
    attempt: 0,
    ticketFailures: 0,
    wsFailures: [],
    gen: 0,
    ticketGen: 0,
    configGen: 0,
    sockGen: 0,
    pollGen: 0,
    wsTicket: null,
    pollTicket: null,
    pollUrl: null,
    pollHealthy: false,
    lastPollAt: 0,
    heartbeatMs: DEFAULT_HEARTBEAT_S * 1000,
    pingN: 0,
    awaitingPong: false,
    clock: null,
    lastFrameAt: 0,
    closing: null,
    reason: null,
    stretch: false,
    downSince: null,
    typingAt: {},
    holdUntil: 0,
    pollByServer: false,
  };
}

// ---- inputs, effects, notes ----

export type LiveInput =
  /** Begin. `stored` = the tab's `sessionStorage` cursor, if any. */
  | { type: "start"; stored: StoredCursor | null }
  | { type: "stop" }
  | { type: "ticket_result"; gen: number; result: HttpResult<TicketAnswer> }
  | { type: "config_result"; gen: number; result: HttpResult<ConfigAnswer> }
  | { type: "socket_open"; gen: number }
  | { type: "socket_message"; gen: number; data: string }
  | { type: "socket_close"; gen: number; code: number }
  | { type: "poll_result"; gen: number; result: HttpResult<PollAnswer> }
  | { type: "timer"; name: TimerName }
  /** The tab became visible (or the app came to the foreground). */
  | { type: "visible" }
  /** Network came back, or the machine woke from sleep: reconnect at once (§3.10). */
  | { type: "wake" }
  | { type: "typing"; room: string; state: "on" | "off" }
  /** The member accepted the terms (`POST /api/member/consent/` succeeded, §4.5). */
  | { type: "consent_accepted" }
  /** The driver caught a throw while stepping or running an effect: recover so the machine never sits with no timer. */
  | { type: "fault" };

/** What the app hears (client.ts `on`). */
export type LiveNote =
  | { kind: "event"; event: LiveEvent; replay: boolean }
  /** Replay finished (or the first long-poll answer came back): reload unread counts over REST (§3.8). */
  | { kind: "synced"; replayed: number; transport: "ws" | "poll" }
  /** Drop chat / task caches and reload over REST. `fresh` = first connect of this tab (no stored cursor). */
  | { kind: "reload"; reason: string }
  | { kind: "typing"; room: string; by: TypingBy; state: "on" | "off"; expiresIn: number }
  | { kind: "server_error"; code: string; detail: string }
  /** The ticket call, or the config recheck in `off`, answered 401 (or 403 with a session code): sign out and show `code` (§3.13 4401). */
  | { kind: "signed_out"; code: string | null }
  /** 426: show "Update Zinwe" / "Reload to update" (§6). `info` = the 426 body when there was one. */
  | { kind: "update_required"; info: unknown }
  /** Ticket 403 `consent_required` (members, §4.5): show "We updated our terms", no retry loop. */
  | { kind: "consent_required" };

export type LiveEffect =
  | { type: "fetch_ticket"; gen: number }
  | { type: "fetch_config"; gen: number }
  | { type: "open_socket"; gen: number; url: string }
  | { type: "send"; frame: ClientFrame }
  | { type: "close_socket"; code: number; reason: string }
  | { type: "poll"; gen: number; url: string; ticket: string; after: string | null }
  | { type: "abort_poll" }
  | { type: "set_timer"; name: TimerName; ms: number }
  | { type: "clear_timer"; name: TimerName }
  | { type: "store_cursor"; value: StoredCursor }
  | { type: "notify"; note: LiveNote };

export interface StepContext {
  /** Local clock, ms. */
  now: number;
  /** One random number in [0, 1) for this step's jitter. */
  rand: number;
}

export interface StepResult {
  state: LiveState;
  effects: LiveEffect[];
}

/** Backoff delay for drop number `attempt` (0-based) with jitter from `rand` in [0, 1). */
export function backoffMs(attempt: number, rand: number): number {
  const base = BACKOFF_STEPS_MS[Math.min(Math.max(attempt, 0), BACKOFF_STEPS_MS.length - 1)];
  return Math.round(base * (1 - JITTER + rand * 2 * JITTER));
}

// ---- status (what F2 reads) ----

export interface LiveStatus {
  phase: Phase;
  /** Where updates come from now: the socket, the long-poll, or today's REST polling. */
  transport: "ws" | "poll" | "rest";
  /** §7.3: stretch chat / task / feed polls to `STRETCHED_POLL_MS` while true. */
  stretchPolls: boolean;
  subject: string | null;
  cursor: string | null;
  reason: string | null;
}

export function statusOf(s: LiveState): LiveStatus {
  const transport = s.phase === "synced" || s.phase === "replaying" ? "ws" : s.phase === "polling" && s.pollHealthy ? "poll" : "rest";
  return { phase: s.phase, transport, stretchPolls: s.stretch, subject: s.subject, cursor: s.cursor, reason: s.reason };
}

/** The interval a REST poll should use now: today's, or the 5 min safety poll while live is healthy (§7.3). */
export function pollIntervalMs(todayMs: number, status: Pick<LiveStatus, "stretchPolls">): number {
  return status.stretchPolls ? Math.max(todayMs, STRETCHED_POLL_MS) : todayMs;
}

/** Server time now, from the latest `ready` / `hb` / long-poll `server_time` plus local time since (§3.8). */
export function serverNowOf(clock: ServerClock | null, localNow: number): number {
  return clock ? clock.server + (localNow - clock.local) : localNow;
}

// ---- helpers on a draft ----

interface Draft {
  s: LiveState;
  fx: LiveEffect[];
  ctx: StepContext;
}

const TERMINAL: readonly Phase[] = ["update_required", "consent_required", "signed_out"];
const SOCKET_PHASES: readonly Phase[] = ["connecting", "replaying", "synced"];

function timer(d: Draft, name: TimerName, ms: number): void {
  d.fx.push({ type: "set_timer", name, ms: Math.max(0, Math.round(ms)) });
}

function clear(d: Draft, ...names: TimerName[]): void {
  for (const name of names) d.fx.push({ type: "clear_timer", name });
}

function note(d: Draft, n: LiveNote): void {
  d.fx.push({ type: "notify", note: n });
}

function nextGen(d: Draft): number {
  d.s.gen += 1;
  return d.s.gen;
}

/** Cursors and ids are digit strings on the wire; a number (or anything else) is read leniently, never trusted. */
export function toCursor(v: unknown): string | null {
  if (typeof v === "string") return v.trim() === "" ? null : v.trim();
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return String(Math.trunc(v));
  return null;
}

function storeCursor(d: Draft, raw: unknown, force = false): void {
  const cursor = toCursor(raw);
  if (cursor === null || d.s.subject === null) return;
  const next = force ? cursor : maxCursor(d.s.cursor, cursor);
  if (next === null) return;
  if (!force && next === d.s.cursor) return;
  d.s.cursor = next;
  d.fx.push({ type: "store_cursor", value: { subject: d.s.subject, cursor: next } });
}

function setClock(d: Draft, serverTime: unknown): void {
  if (typeof serverTime !== "string" || !serverTime) return;
  const ms = Date.parse(serverTime);
  if (Number.isFinite(ms)) d.s.clock = { server: ms, local: d.ctx.now };
}

/** Polls may stretch again (live is healthy). */
function healthy(d: Draft): void {
  clear(d, "grace");
  d.s.stretch = true;
  d.s.downSince = null;
}

/** Live just stopped being healthy: polls stay stretched for the 20 s grace, then go back to today's. */
function unhealthy(d: Draft): void {
  // Armed once per outage: failed reconnects inside the grace must not push it back.
  if (d.s.stretch && d.s.downSince === null) {
    d.s.downSince = d.ctx.now;
    timer(d, "grace", GRACE_MS);
  }
}

/** Live is off for good (or for now): polls back to today's intervals at once. */
function rest(d: Draft): void {
  clear(d, "grace");
  d.s.stretch = false;
  d.s.downSince = null;
}

function dropSocket(d: Draft, code: number, reason: string): void {
  if (d.s.sockGen !== 0) d.fx.push({ type: "close_socket", code, reason });
  d.s.sockGen = 0;
  d.s.wsTicket = null;
  d.s.awaitingPong = false;
  d.s.closing = null;
  // The server's 1-`on`-per-2-s limit is per socket (§3.12): a new socket starts with no typing history.
  d.s.typingAt = {};
  clear(d, "handshake", "idle", "pong", "stable");
}

function dropPoll(d: Draft): void {
  if (d.s.pollGen !== 0) d.fx.push({ type: "abort_poll" });
  d.s.pollGen = 0;
  d.s.pollHealthy = false;
  clear(d, "poll_next");
}

function beginTicket(d: Draft): void {
  clear(d, "retry", "recheck");
  d.s.phase = "ticketing";
  d.s.ticketGen = nextGen(d);
  d.fx.push({ type: "fetch_ticket", gen: d.s.ticketGen });
}

function waitThenTicket(d: Draft, ms: number): void {
  if (ms <= 0) {
    beginTicket(d);
    return;
  }
  d.s.phase = "waiting";
  timer(d, "retry", ms);
}

function backoff(d: Draft): number {
  const ms = backoffMs(d.s.attempt, d.ctx.rand);
  d.s.attempt += 1;
  return ms;
}

/** Forget the long-poll step of the ladder: the next connection tries the socket first. */
function resetLadder(d: Draft): void {
  d.s.mode = "ws";
  d.s.wsProbe = false;
  d.s.wsFailures = [];
  d.s.pollByServer = false;
  clear(d, "ws_retry");
}

function goOff(d: Draft, reason: string, recheckMs: number): void {
  dropSocket(d, 1000, "off");
  dropPoll(d);
  rest(d);
  resetLadder(d);
  d.s.phase = "off";
  d.s.reason = reason;
  clear(d, "retry");
  timer(d, "recheck", recheckMs);
}

function terminal(d: Draft, phase: Phase, reason: string | null, n: LiveNote): void {
  dropSocket(d, 1000, phase);
  dropPoll(d);
  rest(d);
  resetLadder(d);
  clear(d, ...ALL_TIMERS);
  d.s.phase = phase;
  d.s.reason = reason;
  note(d, n);
}

function bodyField(body: unknown, key: string): unknown {
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>)[key] : undefined;
}

function bodyCode(body: unknown): string | null {
  const v = bodyField(body, "code");
  return typeof v === "string" ? v : null;
}

/**
 * A 403 code that means the session itself is gone (§4.2 / §3.13 slugs, plus DRF's own `not_authenticated` /
 * `authentication_failed`), not that live is off. Only these sign out on a 403; `live_off` or an unknown code = off.
 */
export function isAuthCode(code: string | null): boolean {
  if (code === null) return false;
  return code.startsWith("session_") || AUTH_CODES.has(code);
}

const AUTH_CODES: ReadonlySet<string> = new Set(["app_access_off", "member_inactive", "not_authenticated", "authentication_failed"]);

/**
 * One rule for a refused ticket call and a refused config recheck (they carry the same auth, §3.1):
 * 401 or 403 + session code → signed out; 403 `consent_required` → terms screen; 426 → update screen;
 * any other 403, and 404 / 405 (old backend) → off (REST polling, recheck). `true` = handled; `false` = not a refusal (network, 5xx, 429 …).
 */
function refused(d: Draft, status: number, body: unknown): boolean {
  const code = bodyCode(body);
  if (status === 401 || (status === 403 && isAuthCode(code))) {
    terminal(d, "signed_out", code ?? "signed_out", { kind: "signed_out", code });
    return true;
  }
  if (status === 403 && code === "consent_required") {
    terminal(d, "consent_required", code, { kind: "consent_required" });
    return true;
  }
  if (status === 403) {
    goOff(d, code ?? "live_off", RECHECK_MS);
    return true;
  }
  // F2/F10 fix 5: an old backend has no `/api/live/` at all. 404 / 405 is "this server does not do live": off + the
  // 15-min recheck, not a retry every 30 s forever.
  if (status === 404 || status === 405) {
    goOff(d, "live_missing", RECHECK_MS);
    return true;
  }
  if (status === 426) {
    terminal(d, "update_required", "update_required", { kind: "update_required", info: body ?? null });
    return true;
  }
  return false;
}

function retryAfterMs(body: unknown): number | null {
  const v = Number(bodyField(body, "retry_after"));
  return Number.isFinite(v) && v > 0 ? v * 1000 : null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function nonEmpty(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

/**
 * A 200 ticket body, read leniently. `null` = not a ticket answer: no JSON (an nginx SPA fallback answering HTML),
 * JSON `null`, or `enabled: true` without a ticket, a subject or the URL this connection needs.
 */
export function readTicket(body: unknown, mode: "ws" | "poll"): TicketAnswer | null {
  if (!isRecord(body)) return null;
  if (body.enabled === false) {
    const recheck = Number(body.recheck_s);
    return { enabled: false, reason: nonEmpty(body.reason) ?? "live_off", ...(Number.isFinite(recheck) && recheck > 0 ? { recheck_s: recheck } : {}) };
  }
  if (body.enabled !== true) return null;
  const transport = body.transport === "poll" ? "poll" : "ws";
  const ticket = nonEmpty(body.ticket);
  const subject = nonEmpty(body.subject);
  const wsUrl = nonEmpty(body.ws_url) ?? "";
  const pollUrl = nonEmpty(body.poll_url) ?? "";
  const needed = transport === "poll" || mode === "poll" ? pollUrl : wsUrl;
  if (ticket === null || subject === null || needed === "") return null;
  const heartbeat = Number(body.heartbeat_s);
  return {
    enabled: true,
    transport,
    ticket,
    expires_in: Number(body.expires_in) || 60,
    ws_url: wsUrl,
    poll_url: pollUrl,
    head: toCursor(body.head) ?? "",
    heartbeat_s: Number.isFinite(heartbeat) ? heartbeat : 0,
    subject,
  };
}

/** A new event: dedupe by id, hand it to the app, then store the cursor (§3.8: write it after the event is applied). */
function deliver(d: Draft, ev: LiveEvent, cursor: unknown, replay: boolean): void {
  if (ev.id === "") {
    // No id to dedupe by (never sent by a server that follows §3.6): apply it, remember nothing.
    note(d, { kind: "event", event: ev, replay });
  } else if (!d.s.seen.includes(ev.id)) {
    d.s.seen = remember(d.s.seen, ev.id);
    note(d, { kind: "event", event: ev, replay });
  }
  storeCursor(d, cursor);
}

/** The envelope of an `ev` frame or a long-poll event, read leniently (ids as strings, `fetch` only when true). */
function toEvent(raw: { id?: unknown; type?: unknown; at?: unknown; data?: unknown; fetch?: unknown }): LiveEvent {
  return {
    id: toCursor(raw.id) ?? "",
    type: String(raw.type ?? ""),
    at: String(raw.at ?? ""),
    data: raw.data,
    ...(raw.fetch === true ? { fetch: true } : {}),
  };
}

function startPoll(d: Draft, ticket: string, url: string): void {
  dropSocket(d, 1000, "poll");
  d.s.phase = "polling";
  d.s.pollTicket = ticket;
  d.s.pollUrl = url;
  d.s.pollHealthy = false;
  issuePoll(d);
}

function issuePoll(d: Draft): void {
  if (d.s.pollTicket === null || d.s.pollUrl === null) return;
  d.s.pollGen = nextGen(d);
  d.s.lastPollAt = d.ctx.now;
  d.fx.push({ type: "poll", gen: d.s.pollGen, url: d.s.pollUrl, ticket: d.s.pollTicket, after: d.s.cursor });
}

function openSocket(d: Draft, ticket: string, url: string): void {
  dropPoll(d);
  d.s.phase = "connecting";
  d.s.wsTicket = ticket;
  d.s.closing = null;
  d.s.sockGen = nextGen(d);
  d.fx.push({ type: "open_socket", gen: d.s.sockGen, url });
  timer(d, "handshake", HANDSHAKE_MS);
}

/** `ping`; no `pong` (or any frame) within 10 s → reconnect (§3.10). */
function sendPing(d: Draft): void {
  d.s.pingN += 1;
  d.s.awaitingPong = true;
  d.fx.push({ type: "send", frame: { op: "ping", n: d.s.pingN } });
  timer(d, "pong", PONG_MS);
}

function switchToPoll(d: Draft): void {
  d.s.mode = "poll";
  d.s.wsProbe = false;
  d.s.pollByServer = false;
  d.s.wsFailures = [];
  timer(d, "ws_retry", WS_RETRY_MS);
}

/**
 * The socket is gone (`code` from the server, or one the client picked when it gave up). Decide what comes next
 * (§3.10, §3.13). `wasReady` = the handshake had reached `ready`.
 */
function afterSocketLoss(d: Draft, closeCode: number, wasReady: boolean): void {
  const closing = d.s.closing;
  // The server said why in a `closing` frame, but the close itself got lost (TCP reset, a proxy): 1005 / 1006 then.
  const code = (closeCode === 1005 || closeCode === 1006) && closing && Number.isFinite(closing.code) ? closing.code : closeCode;
  dropSocket(d, 1000, "lost");
  unhealthy(d);
  d.s.phase = "waiting";

  if (code === 4401) {
    d.s.reason = closing?.reason ?? "ticket";
    // New ticket at once the first time; repeated 4401s back off so a broken session can't spin.
    waitThenTicket(d, d.s.attempt === 0 ? 0 : backoff(d));
    if (d.s.attempt === 0) d.s.attempt = 1;
    return;
  }
  if (code === 4403) {
    goOff(d, closing?.reason ?? "live_off", RECHECK_MS);
    return;
  }
  if (code === 4409) {
    dropPoll(d);
    rest(d);
    resetLadder(d);
    clear(d, "retry");
    d.s.phase = "replaced";
    d.s.reason = "replaced";
    return;
  }
  if (code === 4426) {
    terminal(d, "update_required", "update_required", { kind: "update_required", info: null });
    return;
  }

  d.s.reason = closing?.reason ?? `closed_${code}`;
  if (!wasReady) {
    const recent = d.s.wsFailures.filter((t) => d.ctx.now - t < WS_FAIL_WINDOW_MS);
    recent.push(d.ctx.now);
    d.s.wsFailures = recent;
    if (d.s.wsProbe || recent.length >= WS_FAILS_TO_POLL) {
      switchToPoll(d);
      beginTicket(d);
      return;
    }
  }
  if (code === 1012 || code === 1001) {
    waitThenTicket(d, d.ctx.rand * RESTART_JITTER_MS);
    return;
  }
  if (code === 4429) {
    const ms = Math.max(backoff(d), Math.round(TOO_MANY_START_MS * (1 - JITTER + d.ctx.rand * 2 * JITTER)));
    waitThenTicket(d, ms);
    d.s.holdUntil = d.ctx.now + ms;
    return;
  }
  waitThenTicket(d, backoff(d));
}

// ---- input handlers ----

function onTicket(d: Draft, result: HttpResult<TicketAnswer>): void {
  const s = d.s;
  if (!result.ok) {
    if (refused(d, result.status, result.body)) return;
    if (result.status === 429) {
      const ms = retryAfterMs(result.body) ?? backoff(d);
      waitThenTicket(d, ms);
      s.holdUntil = d.ctx.now + ms;
      s.reason = "rate_limited";
      return;
    }
    ticketFailed(d, result.status === 0 ? "network" : `ticket_${result.status}`);
    return;
  }

  const answer = readTicket(result.body, s.mode);
  if (answer === null) {
    // A 200 that is not a ticket answer counts as a failed call, never as a crash with no timer left.
    ticketFailed(d, "ticket_bad_answer");
    return;
  }
  s.ticketFailures = 0;
  if (!answer.enabled) {
    goOff(d, answer.reason, (answer.recheck_s ?? RECHECK_MS / 1000) * 1000);
    return;
  }

  if (s.subject !== answer.subject || s.cursor === null) {
    // First connect of this tab (or another signed-in subject): start from `head`; screens reload over REST (§3.3).
    s.subject = answer.subject;
    s.seen = [];
    storeCursor(d, answer.head, true);
    note(d, { kind: "reload", reason: "fresh" });
  }
  s.heartbeatMs = (answer.heartbeat_s > 0 ? answer.heartbeat_s : DEFAULT_HEARTBEAT_S) * 1000;
  s.reason = null;

  if (answer.transport === "poll" && s.mode !== "poll") {
    // The server put this client on long-poll: ask again every 10 minutes whether the socket is allowed (§2).
    s.wsProbe = false;
    if (!s.pollByServer) {
      s.pollByServer = true;
      timer(d, "ws_retry", WS_RETRY_MS);
    }
    startPoll(d, answer.ticket, answer.poll_url);
    return;
  }
  if (s.pollByServer && s.mode !== "poll") {
    s.pollByServer = false;
    clear(d, "ws_retry");
  }
  if (s.mode === "poll") startPoll(d, answer.ticket, answer.poll_url);
  else openSocket(d, answer.ticket, answer.ws_url);
}

/** The ticket call failed (network, 5xx, or a 200 nobody can read): back off; 3 in a row → REST intervals (§2). */
function ticketFailed(d: Draft, reason: string): void {
  d.s.ticketFailures += 1;
  d.s.reason = reason;
  if (d.s.ticketFailures >= TICKET_FAILS_TO_REST) rest(d);
  waitThenTicket(d, backoff(d));
}

function onConfig(d: Draft, result: HttpResult<ConfigAnswer>): void {
  // The 15-min recheck carries the same auth as the ticket call (§3.1), so it answers a refusal the same way: a dead
  // session stops and tells the app (no recheck forever); a 403 `live_off` / unknown stays off and rechecks.
  if (!result.ok && refused(d, result.status, result.body)) return;
  if (result.ok && bodyField(result.body, "enabled") === true) {
    beginTicket(d);
    return;
  }
  // Still off: show the server's current reason (it may have moved, e.g. `company_off` → `plan`).
  const reason = result.ok ? nonEmpty(bodyField(result.body, "reason")) : null;
  if (reason !== null) d.s.reason = reason;
  const recheckS = result.ok ? Number(bodyField(result.body, "recheck_s")) : NaN;
  timer(d, "recheck", Number.isFinite(recheckS) && recheckS > 0 ? recheckS * 1000 : RECHECK_MS);
}

function parseFrame(data: string): ServerFrame | null {
  try {
    const v: unknown = JSON.parse(data);
    if (v && typeof v === "object" && typeof (v as { t?: unknown }).t === "string") return v as ServerFrame;
  } catch {
    // not JSON: ignored
  }
  return null;
}

function onFrame(d: Draft, frame: ServerFrame): void {
  const s = d.s;
  // Any frame proves the socket is alive.
  s.lastFrameAt = d.ctx.now;
  s.awaitingPong = false;
  clear(d, "pong");
  timer(d, "idle", s.heartbeatMs + IDLE_EXTRA_MS);

  switch (frame.t) {
    case "ready":
      clear(d, "handshake");
      s.phase = "replaying";
      s.wsFailures = [];
      if (s.wsProbe || s.mode === "poll") {
        s.wsProbe = false;
        s.mode = "ws";
        clear(d, "ws_retry");
      }
      if (typeof frame.subject === "string" && frame.subject) s.subject = frame.subject;
      if (frame.heartbeat_s > 0) {
        s.heartbeatMs = frame.heartbeat_s * 1000;
        timer(d, "idle", s.heartbeatMs + IDLE_EXTRA_MS);
      }
      setClock(d, frame.server_time);
      timer(d, "stable", STABLE_MS);
      return;
    case "ev":
      deliver(d, toEvent(frame), frame.cursor ?? null, s.phase !== "synced");
      return;
    case "synced":
      storeCursor(d, frame.cursor ?? null);
      if (s.phase !== "synced") {
        s.phase = "synced";
        healthy(d);
        note(d, { kind: "synced", replayed: Number(frame.replayed) || 0, transport: "ws" });
      }
      return;
    case "resync":
      storeCursor(d, frame.cursor ?? null, true);
      note(d, { kind: "reload", reason: frame.reason || "resync" });
      if (s.phase !== "synced") {
        s.phase = "synced";
        healthy(d);
      }
      return;
    case "typing":
      note(d, { kind: "typing", room: frame.room, by: frame.by, state: frame.state, expiresIn: Number(frame.expires_in) || 6 });
      return;
    case "hb":
      setClock(d, frame.server_time);
      storeCursor(d, frame.cursor ?? null);
      return;
    case "pong":
      return;
    case "error":
      note(d, { kind: "server_error", code: String(frame.code), detail: frame.detail ?? "" });
      return;
    case "closing":
      s.closing = { code: Number(frame.code), reason: String(frame.reason ?? "") };
      return;
    default:
      return;
  }
}

function onPoll(d: Draft, result: HttpResult<PollAnswer>): void {
  const s = d.s;
  s.pollGen = 0;
  if (!result.ok) {
    const code = bodyCode(result.body);
    if (result.status === 401) {
      // Old or bad ticket: a new one from Django, then keep polling (mode stays as it is). As on 4401: at once the
      // first time, then back off on repeated 401s with no good poll between, so a ticket z_live keeps refusing
      // (signer key / salt mismatch, clock skew) can't spin ticket → poll → 401.
      if (s.pollHealthy) {
        s.pollHealthy = false;
        unhealthy(d);
      }
      s.pollTicket = null;
      s.reason = code ?? "ticket";
      const first = s.attempt === 0;
      waitThenTicket(d, first ? 0 : backoff(d));
      if (first) s.attempt = 1;
      return;
    }
    if (result.status === 403) {
      goOff(d, code ?? "live_off", RECHECK_MS);
      return;
    }
    if (result.status === 426) {
      terminal(d, "update_required", "update_required", { kind: "update_required", info: result.body ?? null });
      return;
    }
    if (result.status === 429) {
      timer(d, "poll_next", retryAfterMs(result.body) ?? Math.max(POLL_GAP_MS, backoff(d)));
      return;
    }
    pollFailed(d, result.status === 0 ? "network" : `poll_${result.status}`);
    return;
  }

  const body: unknown = result.body;
  if (!isRecord(body)) {
    // A 200 that is not a poll answer (no JSON: an SPA fallback serving index.html; JSON `null`): a failed poll.
    pollFailed(d, "poll_bad_answer");
    return;
  }
  setClock(d, body.server_time);
  const nextTicket = nonEmpty(body.next_ticket);
  if (nextTicket !== null) s.pollTicket = nextTicket;
  const resync = body.resync === true;
  const events = !resync && Array.isArray(body.events) ? body.events.filter(isRecord) : [];
  if (resync) {
    storeCursor(d, body.cursor ?? null, true);
    note(d, { kind: "reload", reason: nonEmpty(body.reason) ?? "resync" });
  } else {
    const first = !s.pollHealthy;
    for (const ev of events) {
      deliver(d, toEvent(ev), null, first);
    }
    storeCursor(d, body.cursor ?? null);
  }
  s.attempt = 0;
  s.reason = null;
  if (!s.pollHealthy) {
    s.pollHealthy = true;
    healthy(d);
    note(d, { kind: "synced", replayed: events.length, transport: "poll" });
  }
  const gap = POLL_GAP_MS - (d.ctx.now - s.lastPollAt);
  if (gap > 0) timer(d, "poll_next", gap);
  else issuePoll(d);
}

/** Network or server error on a poll (or a 200 nobody can read): the ticket may be past its 120 s, so take a new one
 * after the backoff. */
function pollFailed(d: Draft, reason: string): void {
  const s = d.s;
  if (s.pollHealthy) {
    s.pollHealthy = false;
    unhealthy(d);
  }
  s.reason = reason;
  s.pollTicket = null;
  waitThenTicket(d, backoff(d));
}

function onTimer(d: Draft, name: TimerName): void {
  const s = d.s;
  switch (name) {
    case "retry":
      if (s.phase === "waiting") beginTicket(d);
      return;
    case "stable":
      if (s.phase === "replaying" || s.phase === "synced") s.attempt = 0;
      return;
    case "handshake":
      if (s.phase === "connecting") afterSocketLoss(d, 4408, false);
      return;
    case "idle":
      if ((s.phase === "replaying" || s.phase === "synced") && !s.awaitingPong) sendPing(d);
      return;
    case "pong":
      if (s.awaitingPong && SOCKET_PHASES.includes(s.phase)) afterSocketLoss(d, 1006, true);
      return;
    case "recheck":
      if (s.phase === "off") {
        s.configGen = nextGen(d);
        d.fx.push({ type: "fetch_config", gen: s.configGen });
      }
      return;
    case "ws_retry":
      if (s.mode === "poll") {
        // The ladder's 10-minute retry: one socket try; one failure goes straight back to polling.
        s.mode = "ws";
        s.wsProbe = true;
        if (s.phase === "polling") {
          dropPoll(d);
          unhealthy(d);
          beginTicket(d);
        }
      } else if (s.pollByServer) {
        // The server put us on long-poll: a fresh ticket, whose `transport` decides (no probe).
        s.pollByServer = false;
        if (s.phase === "polling") {
          dropPoll(d);
          unhealthy(d);
          beginTicket(d);
        }
      }
      return;
    case "grace":
      if (s.phase !== "synced" && !(s.phase === "polling" && s.pollHealthy)) {
        s.stretch = false;
        s.downSince = null;
      }
      return;
    case "poll_next":
      if (s.phase === "polling" && s.pollGen === 0) issuePoll(d);
      return;
    default:
      return;
  }
}

/** One step of the machine. Never mutates `state`. */
export function step(state: LiveState, input: LiveInput, ctx: StepContext): StepResult {
  const d: Draft = { s: { ...state }, fx: [], ctx };
  const s = d.s;

  switch (input.type) {
    case "start":
      // A new start is allowed from idle and after a terminal phase (signed in again, terms accepted elsewhere).
      if (s.phase !== "idle" && !TERMINAL.includes(s.phase)) break;
      if (input.stored && input.stored.subject && input.stored.cursor) {
        s.subject = input.stored.subject;
        s.cursor = input.stored.cursor;
      }
      s.attempt = 0;
      s.ticketFailures = 0;
      s.reason = null;
      beginTicket(d);
      break;

    case "stop":
      dropSocket(d, 1000, "stop");
      dropPoll(d);
      clear(d, ...ALL_TIMERS);
      resetLadder(d);
      s.phase = "idle";
      s.stretch = false;
      s.downSince = null;
      s.ticketGen = 0;
      s.configGen = 0;
      s.holdUntil = 0;
      s.typingAt = {};
      break;

    case "ticket_result":
      if (s.phase !== "ticketing" || input.gen !== s.ticketGen) break;
      s.ticketGen = 0;
      onTicket(d, input.result);
      break;

    case "config_result":
      if (s.phase !== "off" || input.gen !== s.configGen) break;
      s.configGen = 0;
      onConfig(d, input.result);
      break;

    case "socket_open":
      if (input.gen !== s.sockGen || s.phase !== "connecting" || s.wsTicket === null) break;
      d.fx.push({ type: "send", frame: { op: "auth", ticket: s.wsTicket, cursor: s.cursor, client: s.client } });
      s.wsTicket = null; // single use (§3.3)
      break;

    case "socket_message": {
      if (input.gen !== s.sockGen || !SOCKET_PHASES.includes(s.phase)) break;
      const frame = parseFrame(input.data);
      if (frame) onFrame(d, frame);
      break;
    }

    case "socket_close":
      if (input.gen !== s.sockGen || !SOCKET_PHASES.includes(s.phase)) break;
      s.sockGen = 0; // already closed: no close_socket effect
      afterSocketLoss(d, input.code, s.phase !== "connecting");
      break;

    case "poll_result":
      if (input.gen !== s.pollGen || s.phase !== "polling") break;
      onPoll(d, input.result);
      break;

    case "timer":
      onTimer(d, input.name);
      break;

    case "visible":
      if (s.phase === "replaced") {
        s.reason = null;
        beginTicket(d); // one try (§3.10 4409)
      } else if (s.phase === "waiting") {
        // Early ticket, except inside a rate-limit wait (ticket 429 `retry_after`, 4429's 30 s; §3.12, §3.13).
        if (ctx.now >= s.holdUntil) beginTicket(d);
      } else if ((s.phase === "synced" || s.phase === "replaying") && !s.awaitingPong && ctx.now - s.lastFrameAt >= s.heartbeatMs + IDLE_EXTRA_MS) {
        // Hidden tabs run timers late, so the 45 s idle check may not have fired: probe the socket now (§3.10).
        sendPing(d);
      }
      break;

    case "wake":
      if (s.phase === "waiting") {
        if (ctx.now >= s.holdUntil) beginTicket(d);
      } else if (SOCKET_PHASES.includes(s.phase)) {
        // Reconnect at once and resume from the cursor (§3.10); not a failed open.
        dropSocket(d, 1000, "wake");
        unhealthy(d);
        beginTicket(d);
      } else if (s.phase === "polling" && s.pollGen !== 0) {
        dropPoll(d);
        unhealthy(d);
        beginTicket(d);
      }
      break;

    case "typing": {
      if (!(s.phase === "synced" || s.phase === "replaying") || s.sockGen === 0) break;
      // Forget rooms whose last `on` is older than the 2 s gap: they no longer limit anything (keeps the map small).
      const fresh: Record<string, number> = {};
      let pruned = false;
      for (const [room, at] of Object.entries(s.typingAt)) {
        if (ctx.now - at < TYPING_ON_GAP_MS) fresh[room] = at;
        else pruned = true;
      }
      if (pruned) s.typingAt = fresh;
      const last = s.typingAt[input.room];
      if (input.state === "on") {
        if (last !== undefined && ctx.now - last < TYPING_ON_GAP_MS) break;
        s.typingAt = { ...s.typingAt, [input.room]: ctx.now };
      }
      // `off` keeps the last `on` time: the server's 2 s window (§3.12) does not reset on `off`, so an `on` right after
      // would be dropped there silently while this client thought it went out. The prune above bounds the map.
      d.fx.push({ type: "send", frame: { op: "typing", room: input.room, state: input.state } });
      break;
    }

    case "consent_accepted":
      if (s.phase === "consent_required") {
        s.reason = null;
        beginTicket(d);
      }
      break;

    case "fault":
      // Nothing to recover in idle / terminal / replaced (they wait for the app or the tab on purpose).
      if (s.phase === "idle" || TERMINAL.includes(s.phase) || s.phase === "replaced") break;
      if (s.phase === "off") {
        timer(d, "recheck", RECHECK_MS);
        break;
      }
      dropSocket(d, 1000, "fault");
      dropPoll(d);
      unhealthy(d);
      s.reason = "client_error";
      waitThenTicket(d, backoff(d));
      break;

    default:
      break;
  }

  return { state: s, effects: d.fx };
}

/** True for phases that end the run until the app acts (sign in again, update, accept the terms). */
export function isTerminal(phase: Phase): boolean {
  return TERMINAL.includes(phase);
}
