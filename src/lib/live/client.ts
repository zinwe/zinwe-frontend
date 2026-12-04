/**
 * Live channel driver: runs the pure machine (machine.ts) against real (or fake) transports. Everything outside —
 * HTTP, the socket, timers, storage, the clock — comes in through `LiveDeps`, so tests drive it with the fake server
 * (fakeServer.ts) and the browser uses `browserDeps` (browser.ts).
 *
 * Not wired into any screen yet: F2 (CHAT-02) subscribes the pollers to `on()` and reads `status`.
 */
import { initialState, serverNowOf, statusOf, step } from "./machine.ts";
import type { LiveEffect, LiveInput, LiveNote, LiveState, LiveStatus, StepResult, TimerName } from "./machine.ts";
import type { ClientInfo, ConfigAnswer, HttpResult, PollAnswer, StoredCursor, TicketAnswer } from "./types.ts";

/** The parts of a WebSocket the driver uses (browser `WebSocket` fits). */
export interface SocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface LiveDeps {
  /** `POST /api/live/ticket/` with the caller's own auth header. Never throws: a network failure is `status: 0`. */
  requestTicket(): Promise<HttpResult<TicketAnswer>>;
  /** `GET /api/live/config/`. */
  requestConfig(): Promise<HttpResult<ConfigAnswer>>;
  /** `GET <poll_url>?after=<cursor>&wait=25` with `Authorization: Live <ticket>`. */
  poll(url: string, ticket: string, after: string | null, signal: AbortSignal): Promise<HttpResult<PollAnswer>>;
  openSocket(url: string): SocketLike;
  loadCursor(): StoredCursor | null;
  saveCursor(value: StoredCursor): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  now(): number;
  random(): number;
}

export type LiveListener = (note: LiveNote) => void;
export type StatusListener = (status: LiveStatus) => void;

function sameStatus(a: LiveStatus, b: LiveStatus): boolean {
  return (
    a.phase === b.phase &&
    a.transport === b.transport &&
    a.stretchPolls === b.stretchPolls &&
    a.subject === b.subject &&
    a.cursor === b.cursor &&
    a.reason === b.reason
  );
}

export class LiveClient {
  private readonly deps: LiveDeps;
  private state: LiveState;
  private lastStatus: LiveStatus;
  private readonly listeners = new Set<LiveListener>();
  private readonly statusListeners = new Set<StatusListener>();
  private readonly timers = new Map<TimerName, unknown>();
  private socket: { gen: number; sock: SocketLike } | null = null;
  private pollAbort: AbortController | null = null;
  private readonly queue: LiveInput[] = [];
  private running = false;

  constructor(deps: LiveDeps, client: ClientInfo) {
    this.deps = deps;
    this.state = initialState(client);
    this.lastStatus = statusOf(this.state);
  }

  /** Connect (ticket → socket or long-poll). Safe to call again after `stop()` or a terminal phase. */
  start(): void {
    let stored: StoredCursor | null = null;
    try {
      stored = this.deps.loadCursor();
    } catch {
      stored = null;
    }
    this.dispatch({ type: "start", stored });
  }

  stop(): void {
    this.dispatch({ type: "stop" });
  }

  /** Tab visible / app in the foreground: one new ticket after 4409, reconnect now if waiting. */
  visible(): void {
    this.dispatch({ type: "visible" });
  }

  /** Network back or woke from sleep: reconnect at once, resume from the cursor. */
  wake(): void {
    this.dispatch({ type: "wake" });
  }

  /** Typing in room `g<id>`, `a<member id>` or `t<task id>` (§3.9). Sent only on a live socket. */
  typing(room: string, state: "on" | "off"): void {
    this.dispatch({ type: "typing", room, state });
  }

  /** The member accepted the new terms: try live again. */
  consentAccepted(): void {
    this.dispatch({ type: "consent_accepted" });
  }

  /** Events, reloads, typing, sign-out / update / consent signals. Returns an unsubscribe function. */
  on(listener: LiveListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Status changes (phase, transport, whether polls may stretch). */
  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  get status(): LiveStatus {
    return this.lastStatus;
  }

  /** Server time now in ms (for Undo countdowns, §3.8). Local time until the first frame. */
  serverNow(): number {
    return serverNowOf(this.state.clock, this.deps.now());
  }

  /** Server clock anchor, for `undoSecondsLeft` (order.ts). */
  get clock(): LiveState["clock"] {
    return this.state.clock;
  }

  /**
   * Feed one input through the machine. Inputs raised while effects run are queued, so steps never interleave.
   * A throw (in `step` or while running an effect) never escapes: it would become an unhandled rejection in the
   * transport's `.then` and leave the machine with no timer. It feeds a `fault` input instead, which backs off and
   * takes a new ticket.
   */
  private dispatch(input: LiveInput): void {
    this.queue.push(input);
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length > 0) {
        const next = this.queue.shift() as LiveInput;
        let result: StepResult;
        try {
          result = step(this.state, next, { now: this.deps.now(), rand: this.deps.random() });
        } catch (error) {
          console.error("[live] step failed", next.type, error);
          if (next.type !== "fault") this.queue.push({ type: "fault" });
          continue;
        }
        this.state = result.state;
        let failed = false;
        for (const fx of result.effects) {
          try {
            this.run(fx);
          } catch (error) {
            console.error("[live] effect failed", fx.type, error);
            failed = true;
          }
        }
        if (failed && next.type !== "fault") this.queue.push({ type: "fault" });
        const status = statusOf(this.state);
        if (!sameStatus(status, this.lastStatus)) {
          this.lastStatus = status;
          for (const l of [...this.statusListeners]) this.safe(() => l(status));
        }
      }
    } finally {
      this.running = false;
    }
  }

  private safe(fn: () => void): void {
    try {
      fn();
    } catch (error) {
      // A listener's bug must not stop the channel.
      console.error("[live] listener failed", error);
    }
  }

  private run(fx: LiveEffect): void {
    switch (fx.type) {
      case "fetch_ticket": {
        const gen = fx.gen;
        this.deps.requestTicket().then(
          (result) => this.dispatch({ type: "ticket_result", gen, result }),
          () => this.dispatch({ type: "ticket_result", gen, result: { ok: false, status: 0 } }),
        );
        return;
      }
      case "fetch_config": {
        const gen = fx.gen;
        this.deps.requestConfig().then(
          (result) => this.dispatch({ type: "config_result", gen, result }),
          () => this.dispatch({ type: "config_result", gen, result: { ok: false, status: 0 } }),
        );
        return;
      }
      case "open_socket": {
        this.closeSocket(1000, "replaced_by_client");
        const gen = fx.gen;
        let sock: SocketLike;
        try {
          sock = this.deps.openSocket(fx.url);
        } catch {
          queueMicrotask(() => this.dispatch({ type: "socket_close", gen, code: 1006 }));
          return;
        }
        this.socket = { gen, sock };
        sock.onopen = () => this.dispatch({ type: "socket_open", gen });
        sock.onmessage = (ev) => {
          if (typeof ev.data === "string") this.dispatch({ type: "socket_message", gen, data: ev.data });
        };
        sock.onclose = (ev) => {
          if (this.socket?.gen === gen) this.socket = null;
          this.dispatch({ type: "socket_close", gen, code: typeof ev?.code === "number" ? ev.code : 1006 });
        };
        sock.onerror = () => {
          // The close event that follows carries the code.
        };
        return;
      }
      case "send":
        try {
          this.socket?.sock.send(JSON.stringify(fx.frame));
        } catch {
          // The close event handles a dead socket.
        }
        return;
      case "close_socket":
        this.closeSocket(fx.code, fx.reason);
        return;
      case "poll": {
        this.pollAbort?.abort();
        const controller = new AbortController();
        this.pollAbort = controller;
        const gen = fx.gen;
        this.deps.poll(fx.url, fx.ticket, fx.after, controller.signal).then(
          (result) => {
            if (!controller.signal.aborted) this.dispatch({ type: "poll_result", gen, result });
          },
          () => {
            if (!controller.signal.aborted) this.dispatch({ type: "poll_result", gen, result: { ok: false, status: 0 } });
          },
        );
        return;
      }
      case "abort_poll":
        this.pollAbort?.abort();
        this.pollAbort = null;
        return;
      case "set_timer": {
        const old = this.timers.get(fx.name);
        if (old !== undefined) this.deps.clearTimer(old);
        const name = fx.name;
        const handle = this.deps.setTimer(() => {
          if (this.timers.get(name) === handle) this.timers.delete(name);
          this.dispatch({ type: "timer", name });
        }, fx.ms);
        this.timers.set(name, handle);
        return;
      }
      case "clear_timer": {
        const old = this.timers.get(fx.name);
        if (old !== undefined) {
          this.deps.clearTimer(old);
          this.timers.delete(fx.name);
        }
        return;
      }
      case "store_cursor":
        try {
          this.deps.saveCursor(fx.value);
        } catch {
          // Storage full or blocked: the in-memory cursor still works for this tab.
        }
        return;
      case "notify":
        for (const l of [...this.listeners]) this.safe(() => l(fx.note));
        return;
      default:
        return;
    }
  }

  private closeSocket(code: number, reason: string): void {
    const current = this.socket;
    if (!current) return;
    this.socket = null;
    current.sock.onopen = null;
    current.sock.onmessage = null;
    current.sock.onclose = null;
    current.sock.onerror = null;
    try {
      current.sock.close(code, reason);
    } catch {
      // already closed
    }
  }
}
