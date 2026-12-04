/**
 * A fake live server for tests (core §10.2): Django's ticket / config endpoints and z_live's socket and long-poll,
 * in memory, on a fake clock. It follows the contract closely enough to drive `LiveClient` through every path:
 * handshake, replay from a cursor (with late fills below it), `synced`, `resync` (too old / unknown / backlog), live
 * events, `hb`, `closing` + close codes, single-use tickets, long-poll with `next_ticket`, and forced failures.
 *
 * No browser or Node APIs beyond `queueMicrotask`, so F2's hook tests can reuse it.
 */
import type { LiveDeps, SocketLike } from "./client.ts";
import type { ConfigAnswer, HttpResult, LiveEvent, PollAnswer, StoredCursor, TicketAnswer } from "./types.ts";

// ---- fake clock ----

interface FakeTimer {
  id: number;
  at: number;
  fn: () => void;
}

export class FakeClock {
  now = 1_000_000;
  private nextId = 1;
  private timers: FakeTimer[] = [];

  setTimeout(fn: () => void, ms: number): number {
    const id = this.nextId++;
    this.timers.push({ id, at: this.now + Math.max(0, ms), fn });
    return id;
  }

  clearTimeout(id: unknown): void {
    this.timers = this.timers.filter((t) => t.id !== id);
  }

  /** Pending timers (for asserting a delay). */
  pending(): Array<{ id: number; in: number }> {
    return this.timers.map((t) => ({ id: t.id, in: t.at - this.now })).sort((a, b) => a.in - b.in);
  }

  /** Move time forward, firing due timers in order (timers they set fire too when due). */
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const due = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.timers = this.timers.filter((t) => t !== due);
      this.now = Math.max(this.now, due.at);
      due.fn();
    }
    this.now = end;
  }
}

/** Let promise callbacks and queued socket frames run. */
export async function settle(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

// ---- fake socket ----

export class FakeSocket implements SocketLike {
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  /** Frames the client sent (parsed). */
  readonly sent: Array<Record<string, unknown>> = [];
  readonly url: string;
  open = false;
  closed = false;
  closedBy: "client" | "server" | null = null;
  closeCode: number | null = null;
  /** Server side: subject once `auth` passed. */
  subject: string | null = null;
  synced = false;
  private readonly server: FakeLiveServer;

  constructor(server: FakeLiveServer, url: string) {
    this.server = server;
    this.url = url;
  }

  send(data: string): void {
    if (this.closed) throw new Error("socket closed");
    const frame = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(frame);
    this.server.onClientFrame(this, frame);
  }

  close(code = 1000): void {
    if (this.closed) return;
    this.closed = true;
    this.open = false;
    this.closedBy = "client";
    this.closeCode = code;
    const cb = this.onclose;
    queueMicrotask(() => cb?.({ code }));
  }

  /** Server → client frame (async, in order). */
  push(frame: Record<string, unknown>): void {
    if (this.closed) return;
    const data = JSON.stringify(frame);
    queueMicrotask(() => {
      if (!this.closed) this.onmessage?.({ data });
    });
  }

  /** Server closes this socket, optionally after a `closing` frame. */
  serverClose(code: number, reason?: string): void {
    if (this.closed) return;
    if (reason !== undefined) this.push({ t: "closing", code, reason });
    queueMicrotask(() => {
      if (this.closed) return;
      this.closed = true;
      this.open = false;
      this.closedBy = "server";
      this.closeCode = code;
      this.onclose?.({ code });
    });
  }

  /** Called by the server right after creation. */
  acceptOpen(): void {
    queueMicrotask(() => {
      if (this.closed) return;
      this.open = true;
      this.onopen?.({});
    });
  }
}

// ---- fake server ----

interface StoredEvent extends LiveEvent {
  subject: string;
  createdAt: number;
}

export interface FakeServerOptions {
  subject?: string;
  head?: number;
  transport?: "ws" | "poll";
  heartbeatS?: number;
}

/** Real-looking server time for frame `server_time` (fake clock ms → ISO). */
export function isoAt(ms: number): string {
  return new Date(ms).toISOString();
}

export class FakeLiveServer {
  readonly clock = new FakeClock();
  subject: string;
  transport: "ws" | "poll";
  heartbeatS: number;
  /** Highest event id handed out. */
  head: number;
  /** Ids ≤ this are gone (48 h retention): a cursor below it gets `cursor_too_old`. */
  oldestKept = 0;
  /** Live on? When false, tickets answer `enabled: false`. */
  enabled = true;
  offReason = "company_off";
  offRecheckS = 900;
  /** Server-side clock offset from the fake local clock (to test `server_time`). */
  serverOffsetMs = 0;
  /** Results to return from the next ticket calls, in order (then normal tickets again). */
  readonly ticketQueue: Array<HttpResult<TicketAnswer>> = [];
  readonly configQueue: Array<HttpResult<ConfigAnswer>> = [];
  readonly pollQueue: Array<HttpResult<PollAnswer>> = [];
  /** The next N socket opens fail (closed 1006 before `open`). */
  failNextSockets = 0;
  readonly events: StoredEvent[] = [];
  readonly sockets: FakeSocket[] = [];
  ticketCalls = 0;
  configCalls = 0;
  pollCalls: Array<{ url: string; ticket: string; after: string | null }> = [];
  /** Cursor writes, in order, interleaved with delivered event ids by `trace` (tests check "store after apply"). */
  readonly trace: string[] = [];
  stored: StoredCursor | null = null;
  rand = 0.5;
  /** Answer `ping` with `pong` (false = a dead path that still looks open). */
  answerPings = true;
  private readonly issued = new Map<string, number>();
  private readonly used = new Set<string>();
  private ticketN = 0;
  private openPolls: Array<{ subject: string; after: string | null; resolve: (r: HttpResult<PollAnswer>) => void; timer: number; signal: AbortSignal }> = [];

  constructor(options: FakeServerOptions = {}) {
    this.subject = options.subject ?? "o12";
    this.head = options.head ?? 10240;
    this.transport = options.transport ?? "ws";
    this.heartbeatS = options.heartbeatS ?? 25;
  }

  serverTime(): string {
    return isoAt(this.clock.now + this.serverOffsetMs);
  }

  /** Save an event for `subject` (default: the server's subject) and send it to synced sockets / open polls. */
  emit(type: string, data: unknown, opts: { subject?: string; id?: number; at?: string; fetch?: boolean } = {}): LiveEvent {
    const id = opts.id ?? ++this.head;
    if (id > this.head) this.head = id;
    const ev: StoredEvent = {
      id: String(id),
      type,
      at: opts.at ?? this.serverTime(),
      data,
      ...(opts.fetch ? { fetch: true } : {}),
      subject: opts.subject ?? this.subject,
      createdAt: this.clock.now,
    };
    this.events.push(ev);
    for (const s of this.sockets) {
      if (s.synced && !s.closed && s.subject === ev.subject) s.push({ t: "ev", id: ev.id, cursor: String(this.head), type, at: ev.at, data, ...(ev.fetch ? { fetch: true } : {}) });
    }
    const waiting = this.openPolls.filter((p) => p.subject === ev.subject);
    for (const p of waiting) this.answerPoll(p);
    return ev;
  }

  /** `hb` to every synced socket. */
  heartbeat(): void {
    for (const s of this.live()) s.push({ t: "hb", cursor: String(this.head), server_time: this.serverTime() });
  }

  /** Open, not closed sockets. */
  live(): FakeSocket[] {
    return this.sockets.filter((s) => !s.closed);
  }

  /** The newest socket. */
  last(): FakeSocket | undefined {
    return this.sockets[this.sockets.length - 1];
  }

  closeAll(code: number, reason?: string): void {
    for (const s of this.live()) s.serverClose(code, reason);
  }

  private newTicket(): string {
    const t = `tk${++this.ticketN}`;
    this.issued.set(t, this.clock.now);
    return t;
  }

  private ticketAnswer(): HttpResult<TicketAnswer> {
    if (!this.enabled) return { ok: true, body: { enabled: false, reason: this.offReason, recheck_s: this.offRecheckS } };
    return {
      ok: true,
      body: {
        enabled: true,
        transport: this.transport,
        ticket: this.newTicket(),
        expires_in: 60,
        ws_url: "wss://fake.test/live/ws",
        poll_url: "https://fake.test/live/poll",
        head: String(this.head),
        heartbeat_s: this.heartbeatS,
        subject: this.subject,
      },
    };
  }

  /** Rows for `subject` to send after `cursor`: id > cursor, plus late fills (id ≤ cursor, last 10 min), id order. */
  private rowsAfter(subject: string, cursor: string | null): StoredEvent[] {
    const c = cursor === null ? this.head : Number(cursor);
    return this.events
      .filter((e) => e.subject === subject && (Number(e.id) > c || this.clock.now - e.createdAt <= 10 * 60_000))
      .sort((a, b) => Number(a.id) - Number(b.id));
  }

  /** Handshake and client frames (z_live side). */
  onClientFrame(sock: FakeSocket, frame: Record<string, unknown>): void {
    if (frame.op === "auth") {
      const ticket = String(frame.ticket);
      const issuedAt = this.issued.get(ticket);
      if (issuedAt === undefined || this.used.has(ticket) || this.clock.now - issuedAt > 60_000) {
        sock.serverClose(4401, "ticket");
        return;
      }
      this.used.add(ticket);
      sock.subject = this.subject;
      const cursor = frame.cursor === null || frame.cursor === undefined ? null : String(frame.cursor);
      sock.push({ t: "ready", subject: this.subject, cursor, heartbeat_s: this.heartbeatS, server_time: this.serverTime() });
      if (cursor !== null && Number(cursor) > this.head) {
        sock.push({ t: "resync", reason: "cursor_unknown", cursor: String(this.head) });
        sock.synced = true;
        return;
      }
      if (cursor !== null && Number(cursor) < this.oldestKept) {
        sock.push({ t: "resync", reason: "cursor_too_old", cursor: String(this.head) });
        sock.synced = true;
        return;
      }
      const rows = this.rowsAfter(this.subject, cursor);
      if (rows.length > 500) {
        sock.push({ t: "resync", reason: "backlog_too_big", cursor: String(this.head) });
        sock.synced = true;
        return;
      }
      for (const r of rows) sock.push({ t: "ev", id: r.id, cursor: r.id, type: r.type, at: r.at, data: r.data, ...(r.fetch ? { fetch: true } : {}) });
      sock.push({ t: "synced", cursor: String(this.head), replayed: rows.length });
      sock.synced = true;
      return;
    }
    if (frame.op === "ping") {
      if (this.answerPings) sock.push({ t: "pong", n: frame.n });
      return;
    }
    // typing: recorded in `sent` only.
  }

  private answerPoll(p: { subject: string; after: string | null; resolve: (r: HttpResult<PollAnswer>) => void; timer: number; signal: AbortSignal }): void {
    this.openPolls = this.openPolls.filter((x) => x !== p);
    this.clock.clearTimeout(p.timer);
    const rows = this.rowsAfter(p.subject, p.after);
    p.resolve({
      ok: true,
      body: {
        events: rows.map((r) => ({ id: r.id, type: r.type, at: r.at, data: r.data, ...(r.fetch ? { fetch: true } : {}) })),
        cursor: String(this.head),
        server_time: this.serverTime(),
        next_ticket: this.newTicket(),
      },
    });
  }

  /** `LiveDeps` backed by this server and its clock. */
  deps(): LiveDeps {
    return {
      requestTicket: () => {
        this.ticketCalls += 1;
        const forced = this.ticketQueue.shift();
        return Promise.resolve(forced ?? this.ticketAnswer());
      },
      requestConfig: () => {
        this.configCalls += 1;
        const forced = this.configQueue.shift();
        return Promise.resolve(forced ?? { ok: true, body: { enabled: this.enabled, transport: this.transport } });
      },
      poll: (url, ticket, after, signal) => {
        this.pollCalls.push({ url, ticket, after });
        const forced = this.pollQueue.shift();
        if (forced) return Promise.resolve(forced);
        const issuedAt = this.issued.get(ticket);
        if (issuedAt === undefined || this.clock.now - issuedAt > 120_000) return Promise.resolve({ ok: false, status: 401, body: { code: "ticket" } });
        if (!this.enabled) return Promise.resolve({ ok: false, status: 403, body: { code: "live_off" } });
        if (after !== null && Number(after) < this.oldestKept) {
          return Promise.resolve({ ok: true, body: { resync: true, reason: "cursor_too_old", cursor: String(this.head), server_time: this.serverTime(), next_ticket: this.newTicket() } });
        }
        return new Promise<HttpResult<PollAnswer>>((resolve) => {
          const p = { subject: this.subject, after, resolve, timer: 0, signal };
          const hasRows = this.events.some((e) => e.subject === this.subject && Number(e.id) > (after === null ? this.head : Number(after)));
          this.openPolls.push(p);
          if (hasRows) {
            this.answerPoll(p);
            return;
          }
          p.timer = this.clock.setTimeout(() => this.answerPoll(p), 25_000);
          signal.addEventListener("abort", () => {
            this.openPolls = this.openPolls.filter((x) => x !== p);
            this.clock.clearTimeout(p.timer);
          });
        });
      },
      openSocket: (url) => {
        const sock = new FakeSocket(this, url);
        this.sockets.push(sock);
        if (this.failNextSockets > 0) {
          this.failNextSockets -= 1;
          sock.serverClose(1006);
        } else {
          sock.acceptOpen();
        }
        return sock;
      },
      loadCursor: () => this.stored,
      saveCursor: (value) => {
        this.stored = value;
        this.trace.push(`store:${value.cursor}`);
      },
      setTimer: (fn, ms) => this.clock.setTimeout(fn, ms),
      clearTimer: (handle) => this.clock.clearTimeout(handle),
      now: () => this.clock.now,
      random: () => this.rand,
    };
  }
}
