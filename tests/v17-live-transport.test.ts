/**
 * v1.7 live channel, web client (BE-01, F1): the browser transports in src/lib/live/transport.ts, with `fetch`,
 * `window` (sessionStorage, location) and `WebSocket` stubbed on `globalThis`. A separate file because it replaces
 * globals (node --test runs each file in its own process).
 * Run: npm test (node --test; Node strips the types).
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { LiveClient } from "../src/lib/live/client.ts";
import { call, CURSOR_KEY, transportDeps } from "../src/lib/live/transport.ts";

type Req = { url: string; init: RequestInit };

const g = globalThis as unknown as Record<string, unknown>;
const saved: Record<string, unknown> = {};
let requests: Req[] = [];
let answer: (req: Req) => Promise<Response> = () => Promise.resolve(Response.json({}));
let storage: Map<string, string>;
let storageThrows = false;
const sockets: StubSocket[] = [];

class StubSocket {
  static OPEN = 1;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  readonly sent: string[] = [];
  closed: number | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    sockets.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(code = 1000): void {
    this.closed = code;
  }
}

beforeEach(() => {
  for (const k of ["fetch", "window", "WebSocket"]) saved[k] = g[k];
  requests = [];
  sockets.length = 0;
  storage = new Map();
  storageThrows = false;
  g.fetch = (url: string, init: RequestInit) => {
    const req = { url, init };
    requests.push(req);
    return answer(req);
  };
  g.window = {
    location: { protocol: "https:", host: "dev.zinwe.io" },
    sessionStorage: {
      getItem: (k: string) => {
        if (storageThrows) throw new Error("blocked");
        return storage.get(k) ?? null;
      },
      setItem: (k: string, v: string) => {
        if (storageThrows) throw new Error("quota");
        storage.set(k, v);
      },
    },
  };
  g.WebSocket = StubSocket;
});

afterEach(() => {
  for (const k of Object.keys(saved)) g[k] = saved[k];
});

const headersOf = (req: Req) => req.init.headers as Record<string, string>;

const ON = {
  enabled: true,
  transport: "ws",
  ticket: "tk1",
  expires_in: 60,
  ws_url: "/live/ws",
  poll_url: "/live/poll",
  head: "500",
  heartbeat_s: 25,
  subject: "o12",
};

test("transport: ticket = POST /api/live/ticket/ with the account token, the app header, `{client: web}`, no cookies", async () => {
  answer = () => Promise.resolve(Response.json(ON));
  const deps = transportDeps({ apiBase: "https://api.zinwe.io/", authHeader: () => "Token abc", appHeader: "web/1.7.0" });
  const r = await deps.requestTicket();
  assert.deepEqual(r, { ok: true, body: ON });
  assert.equal(requests.length, 1);
  const req = requests[0];
  assert.equal(req.url, "https://api.zinwe.io/api/live/ticket/");
  assert.equal(req.init.method, "POST");
  assert.equal(req.init.credentials, "omit");
  assert.equal(req.init.body, JSON.stringify({ client: "web" }));
  assert.deepEqual(headersOf(req), { Accept: "application/json", Authorization: "Token abc", "X-Zinwe-App": "web/1.7.0", "Content-Type": "application/json" });
});

test("transport: a member token is sent as is; no app header unless asked", async () => {
  answer = () => Promise.resolve(Response.json(ON));
  await transportDeps({ apiBase: "", authHeader: () => "Member zm_x" }).requestTicket();
  assert.equal(requests[0].url, "/api/live/ticket/");
  assert.equal(headersOf(requests[0]).Authorization, "Member zm_x");
  assert.equal("X-Zinwe-App" in headersOf(requests[0]), false);
});

test("transport: signed out → 401 signed_out without calling the server", async () => {
  const deps = transportDeps({ apiBase: "", authHeader: () => null });
  assert.deepEqual(await deps.requestTicket(), { ok: false, status: 401, body: { code: "signed_out" } });
  assert.deepEqual(await deps.requestConfig(), { ok: false, status: 401, body: { code: "signed_out" } });
  assert.equal(requests.length, 0);
});

test("transport: error answers keep status and body; 429 takes Retry-After when the body has no retry_after; network failure = status 0", async () => {
  const deps = transportDeps({ apiBase: "", authHeader: () => "Token abc" });
  const update = { code: "update_required", detail: "Update Zinwe to keep going.", min_version: "1.7.2" };
  answer = () => Promise.resolve(Response.json(update, { status: 426 }));
  assert.deepEqual(await deps.requestTicket(), { ok: false, status: 426, body: update });

  answer = () => Promise.resolve(Response.json({ code: "throttled" }, { status: 429, headers: { "Retry-After": "12" } }));
  assert.deepEqual(await deps.requestTicket(), { ok: false, status: 429, body: { code: "throttled", retry_after: 12 } });
  answer = () => Promise.resolve(Response.json({ retry_after: 3 }, { status: 429, headers: { "Retry-After": "12" } }));
  assert.deepEqual(await deps.requestTicket(), { ok: false, status: 429, body: { retry_after: 3 } });
  answer = () => Promise.resolve(new Response("busy", { status: 429, headers: { "Retry-After": "5" } }));
  assert.deepEqual(await deps.requestTicket(), { ok: false, status: 429, body: { retry_after: 5 } });

  answer = () => Promise.resolve(new Response("<html>bad gateway</html>", { status: 502 }));
  assert.deepEqual(await deps.requestTicket(), { ok: false, status: 502, body: undefined });
  answer = () => Promise.reject(new TypeError("Failed to fetch"));
  assert.deepEqual(await deps.requestTicket(), { ok: false, status: 0 });
});

test("transport: config = GET /api/live/config/ with the account token", async () => {
  answer = () => Promise.resolve(Response.json({ enabled: true, transport: "ws" }));
  const r = await transportDeps({ apiBase: "", authHeader: () => "Token abc" }).requestConfig();
  assert.deepEqual(r, { ok: true, body: { enabled: true, transport: "ws" } });
  assert.equal(requests[0].url, "/api/live/config/");
  assert.equal(requests[0].init.method, "GET");
  assert.equal(headersOf(requests[0]).Authorization, "Token abc");
});

test("transport: long-poll carries only `Authorization: Live <ticket>` and `?after=&wait=25`", async () => {
  const body = { events: [], cursor: "501", server_time: "2026-12-10T09:30:00Z", next_ticket: "tk2" };
  answer = () => Promise.resolve(Response.json(body));
  const deps = transportDeps({ apiBase: "", authHeader: () => "Token abc", appHeader: "web/1.7.0" });
  const r = await deps.poll("https://zinwe.io/live/poll", "tk1", "500", new AbortController().signal);
  assert.deepEqual(r, { ok: true, body });
  assert.equal(requests[0].url, "https://zinwe.io/live/poll?after=500&wait=25");
  assert.deepEqual(headersOf(requests[0]), { Accept: "application/json", Authorization: "Live tk1" });
  assert.equal(requests[0].init.credentials, "omit");
});

test("transport: aborting a held poll answers status 0 (the client ignores it)", async () => {
  answer = (req) =>
    new Promise((_, reject) => {
      const fail = () => reject(new DOMException("aborted", "AbortError"));
      if (req.init.signal?.aborted) fail();
      else req.init.signal?.addEventListener("abort", fail);
    });
  const controller = new AbortController();
  const pending = transportDeps({ apiBase: "", authHeader: () => "Token abc" }).poll("/live/poll", "tk1", null, controller.signal);
  controller.abort();
  assert.deepEqual(await pending, { ok: false, status: 0 });
  // Already aborted before the call: no wait either.
  const done = new AbortController();
  done.abort();
  const before = requests.length;
  assert.deepEqual(await call("/x", { method: "GET" }, 40_000, done.signal), { ok: false, status: 0 });
  assert.equal(requests.length, before, "nothing sent");
});

test("transport: cursor in sessionStorage round-trips; junk, another shape or blocked storage read as none", () => {
  const deps = transportDeps({ apiBase: "", authHeader: () => "Token abc" });
  assert.equal(deps.loadCursor(), null);
  deps.saveCursor({ subject: "o12", cursor: "10247" });
  assert.equal(storage.get(CURSOR_KEY), JSON.stringify({ subject: "o12", cursor: "10247" }));
  assert.deepEqual(deps.loadCursor(), { subject: "o12", cursor: "10247" });
  storage.set(CURSOR_KEY, "{not json");
  assert.equal(deps.loadCursor(), null);
  storage.set(CURSOR_KEY, "null");
  assert.equal(deps.loadCursor(), null);
  storage.set(CURSOR_KEY, JSON.stringify({ subject: "o12", cursor: 10247 }));
  assert.equal(deps.loadCursor(), null);
  storageThrows = true;
  assert.equal(deps.loadCursor(), null);
  assert.doesNotThrow(() => deps.saveCursor({ subject: "o12", cursor: "1" }));
});

test("transport: the socket opens on the ticket's URL (root-relative made absolute for this page)", () => {
  const deps = transportDeps({ apiBase: "", authHeader: () => "Token abc" });
  deps.openSocket("/live/ws");
  deps.openSocket("wss://zinwe.io/live/ws");
  assert.deepEqual(
    sockets.map((s) => s.url),
    ["wss://dev.zinwe.io/live/ws", "wss://zinwe.io/live/ws"],
  );
});

test("transport + client: start → ticket → socket on the page host → auth frame with head; cursor kept in sessionStorage", async () => {
  answer = () => Promise.resolve(Response.json(ON));
  const deps = transportDeps({ apiBase: "", authHeader: () => "Token abc" });
  const live = new LiveClient({ ...deps, setTimer: () => 0, clearTimer: () => {} }, { app: "web", version: "1.7.0" });
  live.start();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(sockets.length, 1);
  const sock = sockets[0];
  assert.equal(sock.url, "wss://dev.zinwe.io/live/ws");
  sock.onopen?.({});
  assert.deepEqual(JSON.parse(sock.sent[0]), { op: "auth", ticket: "tk1", cursor: "500", client: { app: "web", version: "1.7.0" } });
  sock.onmessage?.({ data: JSON.stringify({ t: "ready", subject: "o12", cursor: "500", heartbeat_s: 25, server_time: "2026-12-10T09:30:00Z" }) });
  sock.onmessage?.({ data: JSON.stringify({ t: "synced", cursor: "503", replayed: 0 }) });
  assert.equal(live.status.phase, "synced");
  assert.deepEqual(JSON.parse(storage.get(CURSOR_KEY) ?? "null"), { subject: "o12", cursor: "503" });
  live.stop();
  assert.equal(sock.closed, 1000);
});
