/**
 * v1.7 live channel, web client (BE-01, F1): src/lib/live/. Contract `_v2/contracts/core.md` §3, §7.3, §10.2.
 * The pure machine (machine.ts), the which-copy-wins rules (order.ts) and the driver (client.ts) against the in-memory
 * fake server (fakeServer.ts) on a fake clock.
 * Run: npm test (node --test; Node strips the types).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { LiveClient } from "../src/lib/live/client.ts";
import { FakeLiveServer, isoAt, settle } from "../src/lib/live/fakeServer.ts";
import { cmpId, DEDUPE_SIZE, maxCursor, remember } from "../src/lib/live/ids.ts";
import {
  backoffMs,
  initialState,
  pollIntervalMs,
  statusOf,
  step,
  STRETCHED_POLL_MS,
  toCursor,
  type LiveEffect,
  type LiveInput,
  type LiveNote,
  type LiveState,
  type LiveStatus,
} from "../src/lib/live/machine.ts";
import {
  cmpTime,
  placementWins,
  readMarkWins,
  reloadTarget,
  restLineStamp,
  snapshotWins,
  stampOf,
  taskRevWins,
  undoSecondsLeft,
  upgradeDelivery,
  upsertById,
} from "../src/lib/live/order.ts";
import { pollRequestUrl, toSocketUrl } from "../src/lib/live/browserUrls.ts";
import { SLEEP_GAP_MS, SLEEP_TICK_MS, watchSleep } from "../src/lib/live/sleep.ts";
import type { LiveEvent } from "../src/lib/live/types.ts";

const CLIENT = { app: "web", version: "1.7.0" };

// ---------- driver + fake server helpers ----------

function setup(opts: ConstructorParameters<typeof FakeLiveServer>[0] = {}) {
  const server = new FakeLiveServer(opts);
  const client = new LiveClient(server.deps(), CLIENT);
  const notes: LiveNote[] = [];
  const statuses: LiveStatus[] = [];
  client.on((n) => {
    notes.push(n);
    if (n.kind === "event") server.trace.push(`apply:${n.event.id}`);
  });
  client.onStatus((s) => statuses.push(s));
  const events = () => notes.filter((n): n is Extract<LiveNote, { kind: "event" }> => n.kind === "event");
  const kinds = (k: LiveNote["kind"]) => notes.filter((n) => n.kind === k);
  return { server, client, notes, statuses, events, kinds };
}

async function advance(server: FakeLiveServer, ms: number, stepMs = 250): Promise<void> {
  // Small steps so promise chains between timers run like they would in a browser.
  let left = ms;
  while (left > 0) {
    const d = Math.min(stepMs, left);
    server.clock.advance(d);
    left -= d;
    await settle(60);
  }
}

async function started(opts: ConstructorParameters<typeof FakeLiveServer>[0] = {}) {
  const t = setup(opts);
  t.client.start();
  await settle(60);
  return t;
}

// ---------- ids ----------

test("ids: digit strings compare by value (past 2^53), cursors only move forward, the id window keeps the last 500", () => {
  assert.equal(cmpId("9", "10"), -1);
  assert.equal(cmpId("10240", "10240"), 0);
  assert.equal(cmpId("90071992547409930", "90071992547409929"), 1);
  assert.equal(cmpId("007", "7"), 0);
  assert.equal(maxCursor(null, "5"), "5");
  assert.equal(maxCursor("12", "9"), "12");
  let seen: readonly string[] = [];
  for (let i = 1; i <= DEDUPE_SIZE + 1; i++) seen = remember(seen, String(i));
  assert.equal(seen.length, DEDUPE_SIZE);
  assert.equal(seen.includes("1"), false);
  assert.equal(seen.includes("2"), true);
  assert.equal(remember(seen, "300"), seen); // known id: same array
});

// ---------- pure machine ----------

function deepFreeze<T>(o: T): T {
  if (o && typeof o === "object") {
    for (const v of Object.values(o)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}

function run(state: LiveState, input: LiveInput, now = 0, rand = 0.5) {
  return step(deepFreeze(state), input, { now, rand });
}

const ON = (over: Record<string, unknown> = {}) => ({
  ok: true as const,
  body: {
    enabled: true as const,
    transport: "ws" as const,
    ticket: "tk",
    expires_in: 60,
    ws_url: "wss://x/live/ws",
    poll_url: "https://x/live/poll",
    head: "100",
    heartbeat_s: 25,
    subject: "o1",
    ...over,
  },
});

function timerOf(effects: LiveEffect[], name: string): number | undefined {
  const fx = effects.find((e) => e.type === "set_timer" && e.name === name);
  return fx && fx.type === "set_timer" ? fx.ms : undefined;
}

/** Drive the machine from `state` to a `ready` socket; returns the state. */
function connect(state: LiveState, now = 0): LiveState {
  let r = run(state, state.phase === "idle" ? { type: "start", stored: null } : { type: "timer", name: "retry" }, now);
  const t = r.effects.find((e) => e.type === "fetch_ticket");
  assert.ok(t && t.type === "fetch_ticket");
  r = run(r.state, { type: "ticket_result", gen: t.gen, result: ON() }, now);
  const o = r.effects.find((e) => e.type === "open_socket");
  assert.ok(o && o.type === "open_socket");
  r = run(r.state, { type: "socket_open", gen: o.gen }, now);
  r = run(r.state, { type: "socket_message", gen: o.gen, data: JSON.stringify({ t: "ready", subject: "o1", cursor: "100", heartbeat_s: 25, server_time: isoAt(now) }) }, now);
  return r.state;
}

test("machine: step never mutates its input state; ticket → socket → auth frame with the cursor → ready", () => {
  const s0 = initialState(CLIENT);
  const r1 = run(s0, { type: "start", stored: { subject: "o1", cursor: "90" } });
  assert.equal(s0.phase, "idle");
  assert.equal(r1.state.phase, "ticketing");
  const t = r1.effects.find((e) => e.type === "fetch_ticket");
  assert.ok(t && t.type === "fetch_ticket");
  const r2 = run(r1.state, { type: "ticket_result", gen: t.gen, result: ON() });
  assert.equal(r2.state.phase, "connecting");
  assert.equal(r2.state.cursor, "90", "same subject: the stored cursor is kept, not head");
  const o = r2.effects.find((e) => e.type === "open_socket");
  assert.ok(o && o.type === "open_socket");
  assert.equal(o.url, "wss://x/live/ws");
  const r3 = run(r2.state, { type: "socket_open", gen: o.gen });
  assert.deepEqual(r3.effects.find((e) => e.type === "send"), { type: "send", frame: { op: "auth", ticket: "tk", cursor: "90", client: CLIENT } });
  // A stale socket's events are ignored.
  const stale = run(r3.state, { type: "socket_close", gen: o.gen + 99, code: 1006 });
  assert.equal(stale.state.phase, "connecting");
  assert.equal(stale.effects.length, 0);
});

test("machine: backoff 1, 2, 4, 8, 16, 30, 30 s with ±30 % jitter; reset after 60 s connected", () => {
  assert.equal(backoffMs(0, 0), 700);
  assert.equal(backoffMs(0, 0.5), 1000);
  assert.equal(backoffMs(0, 0.999999), 1300);
  assert.equal(backoffMs(5, 0.5), 30_000);
  assert.equal(backoffMs(12, 0.5), 30_000);
  assert.equal(backoffMs(3, 1 - 1e-9), 10_400);

  let s = initialState(CLIENT);
  const delays: number[] = [];
  for (let i = 0; i < 7; i++) {
    s = connect(s);
    const r = run(s, { type: "socket_close", gen: s.sockGen, code: 1006 });
    assert.equal(r.state.phase, "waiting");
    delays.push(timerOf(r.effects, "retry") ?? -1);
    s = r.state;
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000]);

  s = connect(s);
  s = run(s, { type: "timer", name: "stable" }).state;
  const r = run(s, { type: "socket_close", gen: s.sockGen, code: 1006 });
  assert.equal(timerOf(r.effects, "retry"), 1000, "60 s connected resets the backoff");
});

test("machine: status says when REST polls may stretch to 5 min (§7.3)", () => {
  const s = connect(initialState(CLIENT));
  assert.equal(statusOf(s).transport, "ws");
  const synced = run(s, { type: "socket_message", gen: s.sockGen, data: JSON.stringify({ t: "synced", cursor: "100", replayed: 0 }) }).state;
  assert.equal(statusOf(synced).stretchPolls, true);
  assert.equal(pollIntervalMs(15_000, statusOf(synced)), STRETCHED_POLL_MS);
  assert.equal(pollIntervalMs(15_000, statusOf(initialState(CLIENT))), 15_000);
  assert.equal(pollIntervalMs(600_000, { stretchPolls: true }), 600_000, "a poll already slower than 5 min stays as it is");
});

test("machine: cursors and ids that arrive as numbers are read as digit strings; junk is ignored", () => {
  assert.equal(toCursor("10240"), "10240");
  assert.equal(toCursor(10240), "10240");
  assert.equal(toCursor(""), null);
  assert.equal(toCursor(null), null);
  assert.equal(toCursor({}), null);
  assert.equal(toCursor(-1), null);

  const s = connect(initialState(CLIENT));
  const r = run(s, { type: "socket_message", gen: s.sockGen, data: JSON.stringify({ t: "ev", id: 101, cursor: 101, type: "chat.read", at: "2026-12-10T09:30:00Z", data: {} }) });
  const n = r.effects.find((e) => e.type === "notify");
  assert.ok(n && n.type === "notify" && n.note.kind === "event");
  assert.equal(n.note.kind === "event" && n.note.event.id, "101");
  assert.equal(r.state.cursor, "101");
  const hb = run(r.state, { type: "socket_message", gen: s.sockGen, data: JSON.stringify({ t: "hb", cursor: 105, server_time: "2026-12-10T09:30:25Z" }) });
  assert.equal(hb.state.cursor, "105");
  // Not JSON, or no `t`: ignored without a crash.
  assert.equal(run(hb.state, { type: "socket_message", gen: s.sockGen, data: "nope" }).effects.filter((e) => e.type === "notify").length, 0);
  assert.equal(run(hb.state, { type: "socket_message", gen: s.sockGen, data: "[1]" }).effects.filter((e) => e.type === "notify").length, 0);
});

test("machine: an event with no id is still applied (nothing to dedupe by), twice if sent twice", () => {
  const s = connect(initialState(CLIENT));
  const frame = JSON.stringify({ t: "ev", cursor: "100", type: "feed.changed", at: "2026-12-10T09:30:00Z", data: { kinds: ["alert"] } });
  const r1 = run(s, { type: "socket_message", gen: s.sockGen, data: frame });
  const r2 = run(r1.state, { type: "socket_message", gen: s.sockGen, data: frame });
  assert.equal(r1.effects.filter((e) => e.type === "notify").length, 1);
  assert.equal(r2.effects.filter((e) => e.type === "notify").length, 1);
  assert.deepEqual(r2.state.seen, []);
});

test("machine: tab shown after a quiet spell (timers ran late while hidden) → ping now; no pong in 10 s → reconnect", () => {
  const s = connect(initialState(CLIENT), 0); // last frame (`ready`) at 0
  const soon = run(s, { type: "visible" }, 30_000);
  assert.equal(soon.effects.length, 0, "a frame 30 s ago is fresh enough");
  const later = run(s, { type: "visible" }, 50_000);
  assert.deepEqual(later.effects.find((e) => e.type === "send"), { type: "send", frame: { op: "ping", n: 1 } });
  assert.equal(timerOf(later.effects, "pong"), 10_000);
  assert.equal(run(later.state, { type: "visible" }, 51_000).effects.length, 0, "one probe at a time");
  // Any frame answers it.
  const alive = run(later.state, { type: "socket_message", gen: s.sockGen, data: JSON.stringify({ t: "pong", n: 1 }) }, 50_100);
  assert.equal(alive.state.awaitingPong, false);
  assert.equal(run(alive.state, { type: "timer", name: "pong" }, 60_000).state.phase, "replaying");
  // Dead socket: the pong timer reconnects.
  const dead = run(later.state, { type: "timer", name: "pong" }, 60_000);
  assert.equal(dead.state.phase, "waiting");
  assert.ok(dead.effects.some((e) => e.type === "close_socket"));
  assert.equal(timerOf(dead.effects, "retry"), 1_000, "first backoff step, then a new ticket");
});

// ---------- driver against the fake server ----------

test("client: fresh tab takes `head`, asks screens to reload, connects with cursor = head; ready → synced; live event applied, then cursor stored", async () => {
  const { server, client, events, kinds } = await started();
  assert.equal(server.ticketCalls, 1);
  const sock = server.last();
  assert.ok(sock);
  assert.deepEqual(sock.sent[0], { op: "auth", ticket: "tk1", cursor: "10240", client: CLIENT });
  assert.deepEqual(kinds("reload"), [{ kind: "reload", reason: "fresh" }]);
  assert.deepEqual(kinds("synced"), [{ kind: "synced", replayed: 0, transport: "ws" }]);
  assert.deepEqual(server.stored, { subject: "o12", cursor: "10240" });
  assert.equal(client.status.phase, "synced");
  assert.equal(client.status.transport, "ws");
  assert.equal(client.status.stretchPolls, true);

  server.emit("chat.message.new", { conversation_id: 3, kind: "group", line: { id: 9 } });
  await settle(60);
  assert.equal(events().length, 1);
  assert.equal(events()[0].event.type, "chat.message.new");
  assert.equal(events()[0].replay, false);
  assert.deepEqual(server.stored, { subject: "o12", cursor: "10241" });
  assert.deepEqual(server.trace.slice(-2), ["apply:10241", "store:10241"], "the cursor is written after the event is applied");
});

test("client: resume from the sessionStorage cursor replays missed events in id order, then synced; no fresh reload", async () => {
  const t = setup();
  t.server.emit("task.upsert", { task_id: 1, rev: 2 });
  t.server.emit("task.upsert", { task_id: 1, rev: 3 });
  t.server.emit("chat.read", { conversation_id: 3 });
  t.server.stored = { subject: "o12", cursor: "10240" };
  t.client.start();
  await settle(60);
  assert.equal(t.server.last()?.sent[0].cursor, "10240");
  assert.deepEqual(t.events().map((n) => [n.event.id, n.replay]), [["10241", true], ["10242", true], ["10243", true]]);
  assert.deepEqual(t.kinds("synced"), [{ kind: "synced", replayed: 3, transport: "ws" }]);
  assert.equal(t.kinds("reload").length, 0);
  assert.deepEqual(t.server.trace, ["apply:10241", "store:10241", "apply:10242", "store:10242", "apply:10243", "store:10243"]);
});

test("client: a cursor stored for another subject is not used (fresh start from head)", async () => {
  const t = setup();
  t.server.stored = { subject: "o99", cursor: "5" };
  t.client.start();
  await settle(60);
  assert.equal(t.server.last()?.sent[0].cursor, "10240");
  assert.equal(t.kinds("reload").length, 1);
});

test("client: duplicates are dropped by id; a lower id after a higher one is still applied; the cursor never goes back", async () => {
  const { server, events } = await started();
  const sock = server.last();
  assert.ok(sock);
  const frame = { t: "ev", id: "10241", cursor: "10241", type: "chat.message.new", at: isoAt(server.clock.now), data: { n: 1 } };
  sock.push(frame);
  sock.push(frame);
  await settle(60);
  assert.equal(events().length, 1);

  server.emit("task.upsert", { task_id: 7, rev: 4 }, { id: 10245 });
  server.emit("task.upsert", { task_id: 8, rev: 1 }, { id: 10243 }); // committed late (§3.8 gaps)
  await settle(60);
  assert.deepEqual(events().map((n) => n.event.id), ["10241", "10245", "10243"]);
  assert.equal(server.stored?.cursor, "10245");
});

test("client: resync (cursor too old / unknown) → reload over REST, keep the socket, store the server's cursor", async () => {
  for (const [stored, reason] of [["100", "cursor_too_old"], ["99999", "cursor_unknown"]] as const) {
    const t = setup();
    t.server.oldestKept = 5000;
    t.server.stored = { subject: "o12", cursor: stored };
    t.client.start();
    await settle(60);
    assert.deepEqual(t.kinds("reload"), [{ kind: "reload", reason }]);
    assert.equal(t.server.stored?.cursor, "10240", "resync sets the cursor even when it is lower");
    assert.equal(t.client.status.phase, "synced");
    assert.equal(t.server.live().length, 1);
  }
});

test("client: backoff timing after a drop (1 s at rand 0.5), then resume from the stored cursor", async () => {
  const { server } = await started();
  server.emit("chat.message.new", { n: 1 });
  await settle(60);
  server.closeAll(1006);
  await settle(60);
  assert.equal(server.ticketCalls, 1);
  await advance(server, 750);
  assert.equal(server.ticketCalls, 1);
  await advance(server, 250);
  assert.equal(server.ticketCalls, 2);
  assert.equal(server.last()?.sent[0].cursor, "10241");
});

test("client: 1012 (deploy) reconnects at once with 0–5 s jitter; 4429 backs off from 30 s", async () => {
  const a = await started();
  a.server.closeAll(1012);
  await settle(60);
  await advance(a.server, 2250);
  assert.equal(a.server.ticketCalls, 1);
  await advance(a.server, 250);
  assert.equal(a.server.ticketCalls, 2, "rand 0.5 → 2.5 s");

  const b = await started();
  b.server.closeAll(4429);
  await settle(60);
  await advance(b.server, 29_750, 1000);
  assert.equal(b.server.ticketCalls, 1);
  await advance(b.server, 500);
  assert.equal(b.server.ticketCalls, 2, "4429 waits 30 s");
});

test("client: 4401 → new ticket at once; a ticket 401 signs out with its code and stops", async () => {
  const { server, client, kinds } = await started();
  server.closeAll(4401, "signed_out");
  await settle(60);
  assert.equal(server.ticketCalls, 2);
  assert.equal(client.status.phase, "synced");

  server.ticketQueue.push({ ok: false, status: 401, body: { code: "session_revoked", detail: "x" } });
  server.closeAll(4401, "signed_out");
  await advance(server, 5_000);
  assert.deepEqual(kinds("signed_out"), [{ kind: "signed_out", code: "session_revoked" }]);
  assert.equal(client.status.phase, "signed_out");
  assert.equal(client.status.stretchPolls, false);
  const calls = server.ticketCalls;
  await advance(server, 3_600_000, 60_000);
  assert.equal(server.ticketCalls, calls, "no retry after a sign-out");
  assert.equal(server.clock.pending().length, 0);
});

test("client: 4403 → REST polling at once, `GET /api/live/config/` every 15 min, back on when enabled", async () => {
  const { server, client } = await started();
  server.enabled = false;
  server.closeAll(4403, "live_off");
  await settle(60);
  assert.equal(client.status.phase, "off");
  assert.equal(client.status.transport, "rest");
  assert.equal(client.status.stretchPolls, false);
  assert.equal(client.status.reason, "live_off");
  await advance(server, 15 * 60_000, 60_000);
  assert.equal(server.configCalls, 1);
  assert.equal(server.ticketCalls, 1);
  server.enabled = true;
  await advance(server, 15 * 60_000, 60_000);
  assert.equal(server.configCalls, 2);
  assert.equal(server.ticketCalls, 2);
  assert.equal(client.status.phase, "synced");
});

test("client: ticket `enabled: false` → off, recheck after `recheck_s`", async () => {
  const t = setup();
  t.server.enabled = false;
  t.server.offReason = "company_off";
  t.server.offRecheckS = 60;
  t.client.start();
  await settle(60);
  assert.equal(t.client.status.phase, "off");
  assert.equal(t.client.status.reason, "company_off");
  t.server.enabled = true;
  await advance(t.server, 60_000, 5_000);
  assert.equal(t.server.configCalls, 1);
  assert.equal(t.client.status.phase, "synced");
});

test("client: 4426 and ticket 426 → update_required, nothing more", async () => {
  const a = await started();
  a.server.closeAll(4426, "update_required");
  await advance(a.server, 60_000, 5_000);
  assert.equal(a.client.status.phase, "update_required");
  assert.equal(a.kinds("update_required").length, 1);
  assert.equal(a.server.ticketCalls, 1);

  const b = setup();
  const body = { code: "update_required", detail: "Update Zinwe to keep going.", min_version: "1.7.2" };
  b.server.ticketQueue.push({ ok: false, status: 426, body });
  b.client.start();
  await settle(60);
  assert.deepEqual(b.kinds("update_required"), [{ kind: "update_required", info: body }]);
});

test("client: 4409 (replaced) → REST polling, no reconnect on a timer, one new ticket when the tab becomes visible", async () => {
  const { server, client } = await started();
  server.closeAll(4409, "replaced");
  await settle(60);
  assert.equal(client.status.phase, "replaced");
  assert.equal(client.status.stretchPolls, false);
  await advance(server, 3_600_000, 60_000);
  assert.equal(server.ticketCalls, 1);
  client.wake(); // network events don't count either
  await settle(60);
  assert.equal(server.ticketCalls, 1);
  client.visible();
  await settle(60);
  assert.equal(server.ticketCalls, 2);
  assert.equal(client.status.phase, "synced");
});

test("client: ticket 403 consent_required → no retry loop; after the member accepts, a new ticket", async () => {
  const t = setup({ subject: "m34" });
  t.server.ticketQueue.push({ ok: false, status: 403, body: { code: "consent_required" } });
  t.client.start();
  await settle(60);
  assert.equal(t.kinds("consent_required").length, 1);
  await advance(t.server, 3_600_000, 60_000);
  assert.equal(t.server.ticketCalls, 1);
  t.client.consentAccepted();
  await settle(60);
  assert.equal(t.server.ticketCalls, 2);
  assert.equal(t.client.status.phase, "synced");
});

test("client: ticket 429 waits `retry_after`; 3 ticket failures → polls back to today's intervals, retries go on", async () => {
  const a = setup();
  a.server.ticketQueue.push({ ok: false, status: 429, body: { retry_after: 7 } });
  a.client.start();
  await settle(60);
  await advance(a.server, 6_750);
  assert.equal(a.server.ticketCalls, 1);
  await advance(a.server, 250);
  assert.equal(a.server.ticketCalls, 2);

  const b = await started();
  assert.equal(b.client.status.stretchPolls, true);
  b.server.ticketQueue.push({ ok: false, status: 0 }, { ok: false, status: 502 }, { ok: false, status: 0 });
  b.client.wake(); // reconnect at once
  await settle(60);
  await advance(b.server, 1_000 + 2_000);
  assert.equal(b.server.ticketCalls, 4);
  assert.equal(b.client.status.stretchPolls, false, "ticket failed 3 times: live counts as down");
  await advance(b.server, 4_000);
  assert.equal(b.server.ticketCalls, 5);
  assert.equal(b.client.status.phase, "synced");
  assert.equal(b.client.status.stretchPolls, true);
});

test("client: socket down → polls stay stretched for 20 s, then back to today's; restored when live again", async () => {
  const { server, client } = await started();
  server.failNextSockets = 50;
  server.closeAll(1006);
  await settle(60);
  assert.equal(client.status.transport, "rest");
  assert.equal(client.status.stretchPolls, true);
  await advance(server, 19_750);
  assert.equal(client.status.stretchPolls, true);
  await advance(server, 250);
  assert.equal(client.status.stretchPolls, false);
  assert.equal(pollIntervalMs(15_000, client.status), 15_000);
  // The ladder moved to long-poll after 3 failed opens; its first answer makes live healthy again.
  assert.equal(client.status.phase, "polling");
  await advance(server, 15_000, 1_000);
  assert.equal(client.status.transport, "poll");
  assert.equal(client.status.stretchPolls, true);
  assert.equal(pollIntervalMs(15_000, client.status), STRETCHED_POLL_MS);
});

test("client: 3 failed socket opens within 2 min → long-poll (same cursor), events over poll, socket tried again after 10 min", async () => {
  const t = setup();
  t.server.failNextSockets = 3;
  t.client.start();
  await settle(60);
  await advance(t.server, 1_000 + 2_000);
  assert.equal(t.server.sockets.length, 3);
  assert.equal(t.server.pollCalls.length, 1);
  assert.equal(t.server.pollCalls[0].after, "10240");
  assert.equal(t.server.pollCalls[0].url, "https://fake.test/live/poll");
  assert.equal(t.client.status.phase, "polling");
  assert.equal(t.client.status.transport, "rest", "not healthy before the first answer");

  t.server.emit("chat.message.new", { n: 1 });
  await settle(60);
  assert.deepEqual(t.events().map((n) => n.event.id), ["10241"]);
  assert.deepEqual(t.kinds("synced"), [{ kind: "synced", replayed: 1, transport: "poll" }]);
  assert.equal(t.client.status.transport, "poll");
  assert.equal(t.client.status.stretchPolls, true);
  assert.equal(t.server.stored?.cursor, "10241");
  // Next poll at least 1 s after the last one, with next_ticket and the new cursor.
  await advance(t.server, 1_000);
  assert.equal(t.server.pollCalls.length, 2);
  assert.equal(t.server.pollCalls[1].after, "10241");
  assert.notEqual(t.server.pollCalls[1].ticket, t.server.pollCalls[0].ticket);

  await advance(t.server, 10 * 60_000, 5_000);
  assert.equal(t.server.sockets.length, 4, "socket tried again after 10 min");
  assert.equal(t.client.status.phase, "synced");
  assert.equal(t.client.status.transport, "ws");
});

test("client: a failed 10-minute socket retry goes straight back to long-poll", async () => {
  const t = setup();
  t.server.failNextSockets = 4;
  t.client.start();
  await settle(60);
  await advance(t.server, 3_000);
  assert.equal(t.client.status.phase, "polling");
  const polls = t.server.pollCalls.length;
  await advance(t.server, 10 * 60_000, 5_000);
  assert.equal(t.server.sockets.length, 4);
  assert.equal(t.client.status.phase, "polling");
  assert.ok(t.server.pollCalls.length > polls);
});

test("client: ticket `transport: poll` → long-poll from the start; poll 401 takes a new ticket", async () => {
  const t = setup({ transport: "poll" });
  t.client.start();
  await settle(60);
  assert.equal(t.server.sockets.length, 0);
  assert.equal(t.server.pollCalls.length, 1);
  t.server.pollQueue.push({ ok: false, status: 401, body: { code: "ticket" } });
  await advance(t.server, 25_000, 1_000);
  await advance(t.server, 1_000);
  assert.ok(t.server.ticketCalls >= 2);
  assert.equal(t.server.sockets.length, 0);
  assert.equal(t.client.status.phase, "polling");
});

test("client: long-poll resync → reload and the server's cursor", async () => {
  const t = setup({ transport: "poll" });
  t.server.oldestKept = 5000;
  t.server.stored = { subject: "o12", cursor: "100" };
  t.client.start();
  await settle(60);
  assert.deepEqual(t.kinds("reload"), [{ kind: "reload", reason: "cursor_too_old" }]);
  assert.equal(t.server.stored?.cursor, "10240");
});

test("client: no frame for 45 s → ping; a pong keeps the socket; no pong in 10 s → reconnect", async () => {
  const { server } = await started();
  const sock = server.last();
  assert.ok(sock);
  await advance(server, 44_750, 1_000);
  assert.equal(sock.sent.filter((f) => f.op === "ping").length, 0);
  await advance(server, 250);
  assert.deepEqual(sock.sent.at(-1), { op: "ping", n: 1 });
  await advance(server, 15_000, 1_000);
  assert.equal(sock.closed, false);

  // Heartbeats keep it quiet.
  const pings = sock.sent.filter((f) => f.op === "ping").length;
  for (let i = 0; i < 4; i++) {
    await advance(server, 25_000, 1_000);
    server.heartbeat();
    await settle(60);
  }
  assert.equal(sock.sent.filter((f) => f.op === "ping").length, pings);

  server.answerPings = false;
  await advance(server, 45_000, 1_000);
  assert.equal(sock.sent.at(-1)?.op, "ping");
  await advance(server, 10_000, 1_000);
  assert.equal(sock.closed, true);
  assert.equal(sock.closedBy, "client");
  await advance(server, 2_000);
  assert.equal(server.ticketCalls, 2);
  assert.equal(server.live().length, 1);
});

test("client: `hb` moves a quiet subject's cursor and the server clock; Undo countdown from `until` + server_time, never `seconds_left`", async () => {
  const t = setup();
  t.server.serverOffsetMs = 120_000; // server clock 2 min ahead of this PC
  t.client.start();
  await settle(60);
  t.server.emit("chat.message.new", {}, { subject: "m99" }); // someone else's event moves head
  t.server.heartbeat();
  await settle(60);
  assert.equal(t.server.stored?.cursor, "10241", "hb cursor stored for a quiet subject (X-10)");
  assert.equal(t.events().length, 0);

  const until = isoAt(t.server.clock.now + 120_000 + 200_000);
  t.server.emit("task.upsert", { task_id: 5, rev: 9, task: { my_undo: { until, seconds_left: 300 } } });
  await settle(60);
  assert.equal(undoSecondsLeft(until, t.client.clock, t.server.clock.now), 200);
  assert.equal(Math.round((t.client.serverNow() - t.server.clock.now) / 1000), 120);
  await advance(t.server, 50_000, 5_000);
  assert.equal(undoSecondsLeft(until, t.client.clock, t.server.clock.now), 150);
  assert.equal(undoSecondsLeft(until, null, t.server.clock.now + 10_000_000), 0);
});

test("client: typing frames out (one `on` per room per 2 s, `off` always) and in", async () => {
  const { server, client, kinds } = await started();
  const sock = server.last();
  assert.ok(sock);
  client.typing("g12", "on");
  client.typing("g12", "on");
  client.typing("a7", "on");
  await advance(server, 2_000);
  client.typing("g12", "on");
  client.typing("g12", "off");
  await settle(60);
  assert.deepEqual(
    sock.sent.filter((f) => f.op === "typing"),
    [
      { op: "typing", room: "g12", state: "on" },
      { op: "typing", room: "a7", state: "on" },
      { op: "typing", room: "g12", state: "on" },
      { op: "typing", room: "g12", state: "off" },
    ],
  );
  sock.push({ t: "typing", room: "g12", by: { kind: "member", member_id: 7, name: "Karan" }, state: "on", expires_in: 6 });
  sock.push({ t: "error", code: "bad_room", detail: "no" });
  await settle(60);
  assert.deepEqual(kinds("typing"), [{ kind: "typing", room: "g12", by: { kind: "member", member_id: 7, name: "Karan" }, state: "on", expiresIn: 6 }]);
  assert.deepEqual(kinds("server_error"), [{ kind: "server_error", code: "bad_room", detail: "no" }]);
});

test("client: wake reconnects at once (waiting or connected) and resumes from the cursor", async () => {
  const { server, client } = await started();
  server.emit("chat.message.new", {});
  await settle(60);
  client.wake();
  await settle(60);
  assert.equal(server.ticketCalls, 2);
  assert.equal(server.sockets[0].closed, true);
  assert.equal(server.last()?.sent[0].cursor, "10241");

  server.closeAll(1006);
  await settle(60);
  assert.equal(client.status.phase, "waiting");
  client.wake();
  await settle(60);
  assert.equal(server.ticketCalls, 3);
});

test("client: stop closes the socket, clears timers and ignores late answers; start again works", async () => {
  const { server, client } = await started();
  client.stop();
  await settle(60);
  assert.equal(server.sockets[0].closed, true);
  assert.equal(server.clock.pending().length, 0);
  assert.equal(client.status.phase, "idle");
  assert.equal(client.status.stretchPolls, false);
  client.start();
  await settle(60);
  assert.equal(client.status.phase, "synced");
  assert.equal(server.last()?.sent[0].cursor, "10240");
});

test("client: stop while the ticket call is in flight → its late answer is ignored, no socket opens", async () => {
  const t = setup();
  t.client.start();
  t.client.stop();
  await settle(60);
  assert.equal(t.server.ticketCalls, 1);
  assert.equal(t.server.sockets.length, 0);
  assert.equal(t.client.status.phase, "idle");
  assert.equal(t.server.clock.pending().length, 0);
});

test("client: replies to a probe ping keep the socket after the tab is shown again", async () => {
  const { server, client } = await started();
  const sock = server.last();
  assert.ok(sock);
  // Simulate a hidden tab: the clock jumps without timers firing, then the tab is shown.
  server.clock.now += 50_000;
  client.visible();
  await settle(60);
  assert.deepEqual(sock.sent.at(-1), { op: "ping", n: 1 });
  await advance(server, 10_000, 1_000);
  assert.equal(sock.closed, false, "the pong came back");
  assert.equal(client.status.phase, "synced");
});

test("client: `fetch: true` events keep their id keys and map to the REST call to reload", async () => {
  const { server, events } = await started();
  server.emit("chat.message.new", { conversation_id: 12, line_id: 900 }, { fetch: true });
  server.emit("task.upsert", { task_id: 4, rev: 7 }, { fetch: true });
  await settle(60);
  const evs = events().map((n) => n.event);
  assert.equal(evs[0].fetch, true);
  assert.deepEqual(reloadTarget(evs[0]), { kind: "chat_new", conversationId: 12, lineId: 900 });
  assert.deepEqual(reloadTarget(evs[1]), { kind: "task", taskId: 4, rev: 7 });
});

// ---------- which copy wins (order.ts) ----------

const ev = (id: string, at: string, type = "chat.message.edited", data: unknown = {}): LiveEvent => ({ id, type, at, data });

test("order: times compare to the microsecond, zones included", () => {
  assert.equal(cmpTime("2026-12-10T09:30:01.123456Z", "2026-12-10T09:30:01.123457Z"), -1);
  assert.equal(cmpTime("2026-12-10T09:30:01.1234Z", "2026-12-10T09:30:01.123400Z"), 0);
  assert.equal(cmpTime("2026-12-10T15:00:01.000001+05:30", "2026-12-10T09:30:01Z"), 1);
  assert.equal(cmpTime(null, "2026-12-10T09:30:01Z"), -1);
});

test("order: tasks by rev (a lower or equal rev is dropped, tombstones too); task.placed by updated_at", () => {
  assert.equal(taskRevWins(undefined, 1), true);
  assert.equal(taskRevWins(5, 4), false);
  assert.equal(taskRevWins(5, 5), false);
  assert.equal(taskRevWins(5, 6), true);
  const tombstone = 8; // after task.removed rev 8, a replayed upsert rev 7 must not bring it back
  assert.equal(taskRevWins(tombstone, 7), false);
  assert.equal(placementWins("2026-12-10T09:30:02Z", "2026-12-10T09:30:01Z"), false, "an older task.placed is ignored");
  assert.equal(placementWins("2026-12-10T09:30:02Z", "2026-12-10T09:30:02Z"), false);
  assert.equal(placementWins("2026-12-10T09:30:02Z", "2026-12-10T09:30:03Z"), true);
  assert.equal(placementWins(null, "2026-12-10T09:30:03Z"), true);
});

test("order: chat snapshots by envelope `at` (ties → higher id); a lower id is not dropped for being lower", () => {
  const held = stampOf(ev("500", "2026-12-10T09:30:01.000002Z"));
  assert.equal(snapshotWins(held, ev("499", "2026-12-10T09:30:01.000003Z")), true, "lower id, newer at: applies");
  assert.equal(snapshotWins(held, ev("501", "2026-12-10T09:30:01.000001Z")), false, "older at: ignored");
  assert.equal(snapshotWins(held, ev("501", "2026-12-10T09:30:01.000002Z")), true, "tie: higher id wins");
  assert.equal(snapshotWins(held, ev("499", "2026-12-10T09:30:01.000002Z")), false, "tie: lower id loses");
  assert.equal(snapshotWins(null, ev("1", "2026-12-10T09:30:01Z")), true);
  // A late chat.conversation.removed older than the held conversation (re-added since) is ignored (X-09).
  const conv = stampOf(ev("900", "2026-12-10T10:00:00Z", "chat.conversation.upsert"));
  assert.equal(snapshotWins(conv, ev("880", "2026-12-10T09:59:00Z", "chat.conversation.removed")), false);
});

test("order: a REST line with edited_at is not overwritten by an older replayed edit (L10)", () => {
  const rest = restLineStamp({ at: "2026-12-10T09:00:00Z", edited_at: "2026-12-10T09:05:00.000010Z" });
  assert.deepEqual(rest, { at: "2026-12-10T09:05:00.000010Z", id: null });
  assert.equal(snapshotWins(rest, ev("700", "2026-12-10T09:04:00Z")), false);
  assert.equal(snapshotWins(rest, ev("701", "2026-12-10T09:05:00.000010Z")), true, "equal time: the event applies");
  assert.equal(snapshotWins(rest, ev("702", "2026-12-10T09:06:00Z")), true);
  const adminLine = restLineStamp({ created_at: "2026-12-10T08:00:00Z", edited_at: null });
  assert.equal(adminLine.at, "2026-12-10T08:00:00Z");
});

test("order: read marks only move forward; admin chat delivery only upgrades", () => {
  assert.equal(readMarkWins("2026-12-10T09:30:00Z", "2026-12-10T09:29:00Z"), false, "an older read mark is ignored");
  assert.equal(readMarkWins("2026-12-10T09:30:00Z", "2026-12-10T09:30:00Z"), false);
  assert.equal(readMarkWins("2026-12-10T09:30:00Z", "2026-12-10T09:31:00Z"), true);
  assert.equal(readMarkWins(null, "2026-12-10T09:31:00Z"), true);
  assert.equal(upgradeDelivery("read", "delivered"), "read");
  assert.equal(upgradeDelivery("none", "delivered"), "delivered");
  assert.equal(upgradeDelivery(undefined, "read"), "read");
});

test("order: a task thread line arriving as task.chat.message.new and admin_chat.message.new shows once per view (L7)", () => {
  const taskThreadLine = { id: 501, body: "on it", at: "2026-12-10T09:30:00Z" };
  const adminMessage = { id: 501, body: "on it", created_at: "2026-12-10T09:30:00Z" };
  let thread: readonly { id: number | string }[] = [];
  thread = upsertById(thread, taskThreadLine);
  thread = upsertById(thread, adminMessage);
  assert.equal(thread.length, 1);
  const same = upsertById(thread, { id: 501 }, () => false);
  assert.equal(same, thread);
  assert.equal(upsertById(thread, { id: "502" }).length, 2);
});

test("order: reload targets for every type that can be cut, none for whole events", () => {
  const cut = (type: string, data: unknown): LiveEvent => ({ id: "1", type, at: "2026-12-10T09:30:00Z", data, fetch: true });
  assert.deepEqual(reloadTarget(cut("chat.message.edited", { conversation_id: 3, line_id: 4 })), { kind: "chat_edited", conversationId: 3, lineId: 4 });
  assert.deepEqual(reloadTarget(cut("chat.conversation.upsert", { conversation_id: 3 })), { kind: "conversation", conversationId: 3 });
  assert.deepEqual(reloadTarget(cut("admin_chat.message.new", { member_id: 34, message_id: 501 })), { kind: "admin_chat", memberId: 34, messageId: 501 });
  assert.deepEqual(reloadTarget(cut("admin_chat.message.updated", { member_id: 34, message_id: 501 })), { kind: "admin_chat", memberId: 34, messageId: 501 });
  assert.deepEqual(reloadTarget(cut("task.chat.message.new", { task_id: 9, line_id: 77 })), { kind: "task_chat", taskId: 9, lineId: 77 });
  assert.equal(reloadTarget(cut("chat.read", { conversation_id: 3 })), null);
  assert.equal(reloadTarget({ id: "1", type: "task.upsert", at: "x", data: { task_id: 1, rev: 1 } }), null);
});

// ---------- browser URL helpers ----------

test("browser urls: socket URL from the ticket (absolute or root-relative), poll query keeps after + wait", () => {
  assert.equal(toSocketUrl("wss://zinwe.io/live/ws", { protocol: "https:", host: "x" }), "wss://zinwe.io/live/ws");
  assert.equal(toSocketUrl("/live/ws", { protocol: "https:", host: "dev.zinwe.io" }), "wss://dev.zinwe.io/live/ws");
  assert.equal(toSocketUrl("/live/ws", { protocol: "http:", host: "localhost:5173" }), "ws://localhost:5173/live/ws");
  assert.equal(toSocketUrl("https://zinwe.io/live/ws", { protocol: "https:", host: "x" }), "wss://zinwe.io/live/ws");
  assert.equal(pollRequestUrl("https://zinwe.io/live/poll", "10247"), "https://zinwe.io/live/poll?after=10247&wait=25");
  assert.equal(pollRequestUrl("/live/poll?x=1", null), "/live/poll?x=1&wait=25");
});

// ---------- sleep watcher ----------

function sleepEnv() {
  const env = {
    t: 0,
    hiddenNow: false,
    fn: null as null | (() => void),
    cleared: false,
    now: () => env.t,
    setInterval: (fn: () => void, ms: number) => {
      assert.equal(ms, SLEEP_TICK_MS);
      env.fn = fn;
      return 7;
    },
    clearInterval: (h: unknown) => {
      assert.equal(h, 7);
      env.cleared = true;
    },
    hidden: () => env.hiddenNow,
    tick(at: number) {
      env.t = at;
      env.fn?.();
    },
  };
  return env;
}

test("sleep: a tick 30 s or more late while the tab is visible wakes the client; normal ticks and hidden tabs don't", () => {
  const env = sleepEnv();
  let wakes = 0;
  const stop = watchSleep(env, () => wakes++);
  env.tick(5_000);
  env.tick(10_500); // a little late: fine
  assert.equal(wakes, 0);
  env.tick(10_500 + SLEEP_TICK_MS + SLEEP_GAP_MS); // the PC slept 30 s
  assert.equal(wakes, 1);
  env.hiddenNow = true;
  env.tick(200_000); // hidden tabs tick about once a minute: not a wake
  assert.equal(wakes, 1);
  env.hiddenNow = false;
  env.tick(205_000);
  assert.equal(wakes, 1);
  stop();
  assert.equal(env.cleared, true);
});

// ---------- review fixes (wave 2, portal-f1) ----------

function effectOf<K extends LiveEffect["type"]>(effects: LiveEffect[], type: K): Extract<LiveEffect, { type: K }> | undefined {
  return effects.find((e): e is Extract<LiveEffect, { type: K }> => e.type === type);
}

/** Start → ticket answer `result`; returns the step result. */
function afterTicket(result: Extract<LiveInput, { type: "ticket_result" }>["result"], state = initialState(CLIENT), now = 0) {
  const r0 = run(state, { type: "start", stored: null }, now);
  const t = effectOf(r0.effects, "fetch_ticket");
  assert.ok(t);
  return run(r0.state, { type: "ticket_result", gen: t.gen, result }, now);
}

const GOOD_POLL = (over: Record<string, unknown> = {}) => ({
  ok: true as const,
  body: { events: [], cursor: "100", server_time: isoAt(0), next_ticket: "tk-next", ...over },
});

test("fix: a 200 ticket body that is not a ticket answer counts as a failed call (backoff, 3 → REST), never a crash", () => {
  const bad: unknown[] = [
    undefined, // nginx SPA fallback: 200 HTML, not JSON
    null,
    "<!doctype html>",
    [],
    { enabled: "yes" },
    { enabled: true, transport: "ws", ws_url: "wss://x/live/ws", poll_url: "https://x/live/poll", subject: "o1" }, // no ticket
    { enabled: true, transport: "ws", ticket: "tk", poll_url: "https://x/live/poll", subject: "o1" }, // no ws_url
    { enabled: true, transport: "poll", ticket: "tk", ws_url: "wss://x/live/ws", subject: "o1" }, // no poll_url
    { enabled: true, transport: "ws", ticket: "tk", ws_url: "wss://x/live/ws", poll_url: "https://x/live/poll" }, // no subject
  ];
  for (const body of bad) {
    const r = afterTicket({ ok: true, body } as never);
    assert.equal(r.state.phase, "waiting", JSON.stringify(body));
    assert.equal(r.state.reason, "ticket_bad_answer");
    assert.equal(r.state.ticketFailures, 1);
    assert.equal(timerOf(r.effects, "retry"), 1_000, "backoff 1 s at rand 0.5");
    assert.equal(effectOf(r.effects, "open_socket"), undefined);
    assert.equal(effectOf(r.effects, "poll"), undefined);
  }
  // Three in a row → REST intervals at once (§2), retries go on.
  let s = connect(initialState(CLIENT));
  s = run(s, { type: "socket_message", gen: s.sockGen, data: JSON.stringify({ t: "synced", cursor: "100", replayed: 0 }) }).state;
  assert.equal(s.stretch, true);
  s = run(s, { type: "socket_close", gen: s.sockGen, code: 1006 }).state;
  for (let i = 0; i < 3; i++) {
    const r1 = run(s, { type: "timer", name: "retry" });
    const t = effectOf(r1.effects, "fetch_ticket");
    assert.ok(t);
    const r2 = run(r1.state, { type: "ticket_result", gen: t.gen, result: { ok: true, body: null } as never });
    assert.ok(timerOf(r2.effects, "retry") !== undefined);
    s = r2.state;
  }
  assert.equal(s.stretch, false);
  // A good answer still works after them; `enabled: false` with junk fields is still read as off.
  const off = afterTicket({ ok: true, body: { enabled: false, reason: 7, recheck_s: "x" } } as never);
  assert.equal(off.state.phase, "off");
  assert.equal(off.state.reason, "live_off");
  assert.equal(timerOf(off.effects, "recheck"), 15 * 60_000);
});

test("fix: a 200 long-poll answer that is not an object → failed poll (backoff, new ticket), never a wedge", () => {
  for (const body of [undefined, null, "<html>", [1]]) {
    let r = afterTicket(ON({ transport: "poll" }));
    const p = effectOf(r.effects, "poll");
    assert.ok(p);
    r = run(r.state, { type: "poll_result", gen: p.gen, result: GOOD_POLL() }, 500);
    assert.equal(statusOf(r.state).transport, "poll");
    assert.equal(r.state.stretch, true);
    const p2 = effectOf(run(r.state, { type: "timer", name: "poll_next" }, 1_000).effects, "poll");
    assert.ok(p2);
    const after = run(run(r.state, { type: "timer", name: "poll_next" }, 1_000).state, { type: "poll_result", gen: p2.gen, result: { ok: true, body } as never }, 1_200);
    assert.equal(after.state.phase, "waiting", String(body));
    assert.equal(after.state.reason, "poll_bad_answer");
    assert.equal(after.state.pollTicket, null);
    assert.equal(timerOf(after.effects, "retry"), 1_000);
    assert.equal(timerOf(after.effects, "grace"), 20_000, "polls stay stretched only for the 20 s grace");
  }
  // Junk inside a good answer: non-object events are skipped, a non-string next_ticket is not taken.
  let r = afterTicket(ON({ transport: "poll" }));
  const p = effectOf(r.effects, "poll");
  assert.ok(p);
  r = run(r.state, { type: "poll_result", gen: p.gen, result: GOOD_POLL({ events: [null, 5, { id: "101", type: "x", at: isoAt(0), data: {} }], cursor: "101", next_ticket: 9 }) as never });
  const evs = r.effects.filter((e) => e.type === "notify" && e.note.kind === "event");
  assert.equal(evs.length, 1);
  assert.equal(r.state.pollTicket, "tk");
  assert.equal(r.state.cursor, "101");
});

test("fix: `GET /api/live/config/` answering 200 null or junk → recheck again, no throw", () => {
  const off = afterTicket({ ok: true, body: { enabled: false, reason: "company_off", recheck_s: 60 } });
  const r1 = run(off.state, { type: "timer", name: "recheck" });
  const f = effectOf(r1.effects, "fetch_config");
  assert.ok(f);
  for (const body of [null, undefined, "x"]) {
    const r2 = run(r1.state, { type: "config_result", gen: f.gen, result: { ok: true, body } as never });
    assert.equal(r2.state.phase, "off");
    assert.equal(timerOf(r2.effects, "recheck"), 15 * 60_000);
  }
});

test("fix: `fault` input recovers every running phase with a backoff ticket; idle, terminal and replaced stay put", () => {
  const s = connect(initialState(CLIENT));
  const r = run(s, { type: "fault" });
  assert.equal(r.state.phase, "waiting");
  assert.equal(r.state.reason, "client_error");
  assert.ok(effectOf(r.effects, "close_socket"));
  assert.equal(timerOf(r.effects, "retry"), 1_000);
  assert.equal(run(initialState(CLIENT), { type: "fault" }).effects.length, 0);
  const off = afterTicket({ ok: true, body: { enabled: false, reason: "plan" } });
  assert.equal(timerOf(run(off.state, { type: "fault" }).effects, "recheck"), 15 * 60_000);
  const out = afterTicket({ ok: false, status: 401, body: { code: "session_revoked" } });
  assert.equal(run(out.state, { type: "fault" }).effects.length, 0);
});

test("fix: client — a throw while running an effect (poll URL unusable) never leaves the machine with no timer", async () => {
  const server = new FakeLiveServer({ transport: "poll" });
  const deps = server.deps();
  let throwsLeft = 1;
  const client = new LiveClient(
    {
      ...deps,
      poll(url, ticket, after, signal) {
        if (throwsLeft > 0) {
          throwsLeft -= 1;
          throw new TypeError("Invalid URL");
        }
        return deps.poll(url, ticket, after, signal);
      },
    },
    CLIENT,
  );
  const errors: unknown[] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    client.start();
    await settle(60);
    assert.equal(client.status.phase, "waiting");
    assert.equal(client.status.reason, "client_error");
    assert.ok(server.clock.pending().length > 0, "a retry timer is pending");
    assert.equal(errors.length, 1);
    await advance(server, 1_500);
    assert.equal(server.ticketCalls, 2);
    assert.equal(client.status.phase, "polling");
  } finally {
    console.error = realError;
  }
});

test("fix: client — ticket poll, one good poll answer, then a non-JSON 200 → back off, new ticket, polling again", async () => {
  const t = setup({ transport: "poll" });
  t.client.start();
  await settle(60);
  t.server.emit("chat.message.new", { n: 1 });
  await settle(60);
  assert.equal(t.client.status.transport, "poll");
  assert.equal(t.client.status.stretchPolls, true);
  t.server.pollQueue.push({ ok: true, body: undefined } as never);
  await advance(t.server, 1_000);
  assert.equal(t.client.status.phase, "waiting");
  assert.ok(t.server.clock.pending().length > 0);
  await advance(t.server, 1_500);
  assert.equal(t.server.ticketCalls, 2);
  assert.equal(t.client.status.phase, "polling");
  await advance(t.server, 25_000, 1_000);
  assert.equal(t.client.status.transport, "poll");
});

test("fix: long-poll 401 → new ticket at once the first time, then 2 s, 4 s backoff; a good poll resets it", () => {
  let r = afterTicket(ON({ transport: "poll" }));
  const waits: Array<number | undefined> = [];
  let now = 0;
  for (let i = 0; i < 3; i++) {
    const p = effectOf(r.effects, "poll");
    assert.ok(p, `poll ${i}`);
    r = run(r.state, { type: "poll_result", gen: p.gen, result: { ok: false, status: 401, body: { code: "ticket" } } }, now);
    const immediate = effectOf(r.effects, "fetch_ticket");
    waits.push(immediate ? 0 : timerOf(r.effects, "retry"));
    if (!immediate) {
      now += timerOf(r.effects, "retry") ?? 0;
      r = run(r.state, { type: "timer", name: "retry" }, now);
    }
    const t = effectOf(r.effects, "fetch_ticket");
    assert.ok(t);
    r = run(r.state, { type: "ticket_result", gen: t.gen, result: ON({ transport: "poll" }) }, now);
  }
  assert.deepEqual(waits, [0, 2_000, 4_000]);
  // A good answer resets: the next 401 re-tickets at once again.
  const p = effectOf(r.effects, "poll");
  assert.ok(p);
  r = run(r.state, { type: "poll_result", gen: p.gen, result: GOOD_POLL() }, now);
  assert.equal(r.state.attempt, 0);
  r = run(r.state, { type: "timer", name: "poll_next" }, now + 1_000);
  const p2 = effectOf(r.effects, "poll");
  assert.ok(p2);
  r = run(r.state, { type: "poll_result", gen: p2.gen, result: { ok: false, status: 401 } }, now + 1_000);
  assert.ok(effectOf(r.effects, "fetch_ticket"));
});

test("fix: sleep — a tab shown after throttled hidden ticks is not a wake; a real sleep while visible still is", () => {
  const env = sleepEnv();
  let wakes = 0;
  const stop = watchSleep(env, () => wakes++);
  env.tick(5_000);
  env.hiddenNow = true;
  env.tick(65_000); // throttled: once a minute
  env.tick(125_000);
  env.hiddenNow = false;
  env.tick(165_000); // shown; the gap runs from the last hidden tick (40 s)
  assert.equal(wakes, 0);
  env.tick(170_000);
  assert.equal(wakes, 0);
  env.tick(170_000 + SLEEP_TICK_MS + SLEEP_GAP_MS); // slept while visible
  assert.equal(wakes, 1);
  stop();
});

test("fix: sleep — a watcher started in a hidden tab does not wake on the first visible tick", () => {
  const env = sleepEnv();
  env.hiddenNow = true;
  let wakes = 0;
  watchSleep(env, () => wakes++);
  env.hiddenNow = false;
  env.tick(60_000);
  assert.equal(wakes, 0);
});

test("fix: ticket `transport: poll` → a fresh ticket every 10 min (no probe), the server's answer decides", () => {
  let r = afterTicket(ON({ transport: "poll" }));
  assert.equal(r.state.phase, "polling");
  assert.equal(r.state.pollByServer, true);
  assert.equal(timerOf(r.effects, "ws_retry"), 10 * 60_000);
  // A re-ticket while polling (poll 401) does not push the 10-minute timer back.
  const p = effectOf(r.effects, "poll");
  assert.ok(p);
  r = run(r.state, { type: "poll_result", gen: p.gen, result: { ok: false, status: 401 } });
  const t = effectOf(r.effects, "fetch_ticket");
  assert.ok(t);
  r = run(r.state, { type: "ticket_result", gen: t.gen, result: ON({ transport: "poll" }) });
  assert.equal(timerOf(r.effects, "ws_retry"), undefined);
  // 10 minutes: drop the poll, fresh ticket, no wsProbe.
  r = run(r.state, { type: "timer", name: "ws_retry" }, 600_000);
  assert.ok(effectOf(r.effects, "abort_poll"));
  const t2 = effectOf(r.effects, "fetch_ticket");
  assert.ok(t2);
  assert.equal(r.state.wsProbe, false);
  assert.equal(r.state.mode, "ws");
  // Still poll → polling again, timer re-armed.
  const again = run(r.state, { type: "ticket_result", gen: t2.gen, result: ON({ transport: "poll" }) }, 600_000);
  assert.equal(again.state.phase, "polling");
  assert.equal(timerOf(again.effects, "ws_retry"), 10 * 60_000);
  // Socket allowed now → open it, the timer is cleared.
  const ws = run(r.state, { type: "ticket_result", gen: t2.gen, result: ON() }, 600_000);
  assert.equal(ws.state.phase, "connecting");
  assert.equal(ws.state.pollByServer, false);
  assert.ok(ws.effects.some((e) => e.type === "clear_timer" && e.name === "ws_retry") || timerOf(ws.effects, "ws_retry") === undefined);
  // The 3-failures ladder is unchanged: ws_retry there still makes a socket probe.
  const ladder = run({ ...connect(initialState(CLIENT)), mode: "poll", phase: "polling", pollGen: 0 }, { type: "timer", name: "ws_retry" });
  assert.equal(ladder.state.wsProbe, true);
});

test("fix: client — server-directed long-poll re-tickets after 10 min and follows the answer to the socket", async () => {
  const t = setup({ transport: "poll" });
  t.client.start();
  await settle(60);
  assert.equal(t.server.sockets.length, 0);
  await advance(t.server, 9 * 60_000, 5_000);
  const calls = t.server.ticketCalls;
  t.server.transport = "ws";
  await advance(t.server, 70_000, 1_000);
  assert.ok(t.server.ticketCalls > calls);
  assert.equal(t.server.sockets.length, 1);
  assert.equal(t.client.status.phase, "synced");
});

test("fix: a `closing` code wins when the close itself arrives as 1005 / 1006", () => {
  const closeAfter = (closingCode: number, reason: string, closeCode: number) => {
    let s = connect(initialState(CLIENT));
    s = run(s, { type: "socket_message", gen: s.sockGen, data: JSON.stringify({ t: "synced", cursor: "100", replayed: 0 }) }).state;
    s = run(s, { type: "socket_message", gen: s.sockGen, data: JSON.stringify({ t: "closing", code: closingCode, reason }) }).state;
    return run(s, { type: "socket_close", gen: s.sockGen, code: closeCode });
  };
  const replaced = closeAfter(4409, "replaced", 1006);
  assert.equal(replaced.state.phase, "replaced");
  assert.equal(timerOf(replaced.effects, "retry"), undefined, "no reconnect on a timer (X-11)");
  assert.equal(closeAfter(4403, "live_off", 1006).state.phase, "off");
  const revoked = closeAfter(4401, "signed_out", 1005);
  assert.ok(effectOf(revoked.effects, "fetch_ticket"), "4401: new ticket at once");
  // A real close code is not overridden; without a `closing` frame 1006 stays a plain drop.
  assert.equal(closeAfter(4409, "replaced", 1012).state.phase, "waiting");
  let s = connect(initialState(CLIENT));
  s = run(s, { type: "socket_close", gen: s.sockGen, code: 1006 }).state;
  assert.equal(s.phase, "waiting");
});

test("fix: `visible` / `wake` keep a rate-limit wait (ticket 429 retry_after, 4429); ordinary backoff still skips", () => {
  const limited = afterTicket({ ok: false, status: 429, body: { retry_after: 30 } }, initialState(CLIENT), 1_000);
  assert.equal(limited.state.phase, "waiting");
  assert.equal(timerOf(limited.effects, "retry"), 30_000);
  for (const input of [{ type: "visible" }, { type: "wake" }] as const) {
    assert.equal(effectOf(run(limited.state, input, 20_000).effects, "fetch_ticket"), undefined, input.type);
    assert.ok(effectOf(run(limited.state, input, 31_000).effects, "fetch_ticket"), `${input.type} after the wait`);
  }
  let s = connect(initialState(CLIENT));
  const tooMany = run(s, { type: "socket_close", gen: s.sockGen, code: 4429 }, 0);
  assert.equal(timerOf(tooMany.effects, "retry"), 30_000);
  assert.equal(effectOf(run(tooMany.state, { type: "visible" }, 10_000).effects, "fetch_ticket"), undefined);
  s = connect(initialState(CLIENT));
  const drop = run(s, { type: "socket_close", gen: s.sockGen, code: 1006 }, 0);
  assert.ok(effectOf(run(drop.state, { type: "visible" }, 100).effects, "fetch_ticket"));
});

test("fix: client — ticket 429 `retry_after: 30` then tab shown and network back → no ticket before 30 s", async () => {
  const t = setup();
  t.server.ticketQueue.push({ ok: false, status: 429, body: { retry_after: 30 } });
  t.client.start();
  await settle(60);
  await advance(t.server, 5_000);
  t.client.visible();
  t.client.wake();
  await settle(60);
  assert.equal(t.server.ticketCalls, 1);
  await advance(t.server, 25_500, 1_000);
  assert.equal(t.server.ticketCalls, 2);
  assert.equal(t.client.status.phase, "synced");
});

// ---------- wave 2 leftovers (portal-f1-rest): findings 12–15 ----------

test("rest: server-directed long-poll keeps its 10-min socket re-ask through a backoff wait, and stop forgets it", () => {
  // (a) ticket `transport: poll` arms ws_retry (core §2: "Try the socket again every 10 minutes").
  let r = afterTicket(ON({ transport: "poll" }));
  assert.equal(r.state.pollByServer, true);
  assert.equal(timerOf(r.effects, "ws_retry"), 10 * 60_000);
  const p = effectOf(r.effects, "poll");
  assert.ok(p);
  // The poll fails (network) → backoff wait; the 10-min timer fires inside the wait.
  r = run(r.state, { type: "poll_result", gen: p.gen, result: { ok: false, status: 0 } }, 599_000);
  assert.equal(r.state.phase, "waiting");
  r = run(r.state, { type: "timer", name: "ws_retry" }, 600_000);
  assert.equal(effectOf(r.effects, "fetch_ticket"), undefined, "the pending retry ticket is the re-ask");
  assert.equal(r.state.pollByServer, false);
  r = run(r.state, { type: "timer", name: "retry" }, 600_500);
  const t = effectOf(r.effects, "fetch_ticket");
  assert.ok(t);
  // Still poll → the 10-minute re-ask is armed again; it is never lost.
  const again = run(r.state, { type: "ticket_result", gen: t.gen, result: ON({ transport: "poll" }) }, 600_600);
  assert.equal(again.state.phase, "polling");
  assert.equal(again.state.pollByServer, true);
  assert.equal(timerOf(again.effects, "ws_retry"), 10 * 60_000);
  // Stop forgets the server-directed poll and its timer.
  const stopped = run(again.state, { type: "stop" });
  assert.equal(stopped.state.pollByServer, false);
  assert.ok(stopped.effects.some((e) => e.type === "clear_timer" && e.name === "ws_retry"));
});

/** Off (4403 / `enabled: false`) → the 15-min recheck fires → config answers `result`. */
function offThenConfig(result: Extract<LiveInput, { type: "config_result" }>["result"]) {
  const off = afterTicket({ ok: true, body: { enabled: false, reason: "company_off", recheck_s: 900 } });
  assert.equal(off.state.phase, "off");
  const r1 = run(off.state, { type: "timer", name: "recheck" }, 900_000);
  const f = effectOf(r1.effects, "fetch_config");
  assert.ok(f);
  return run(r1.state, { type: "config_result", gen: f.gen, result }, 900_100);
}

test("rest: in `off`, a config 401 (or 403 with a session code) is signed out (stop, tell the app), never another 15-min recheck", () => {
  const revoked = offThenConfig({ ok: false, status: 401, body: { code: "session_revoked", detail: "x" } });
  assert.equal(revoked.state.phase, "signed_out");
  assert.equal(revoked.state.reason, "session_revoked");
  assert.equal(timerOf(revoked.effects, "recheck"), undefined);
  assert.ok(revoked.effects.some((e) => e.type === "clear_timer" && e.name === "recheck"));
  assert.deepEqual(
    revoked.effects.filter((e) => e.type === "notify").map((e) => e.type === "notify" && e.note),
    [{ kind: "signed_out", code: "session_revoked" }],
  );
  assert.equal(statusOf(revoked.state).transport, "rest");
  // A 401 with no body, and a 403 with a session code, are signed out too (403 `live_off` stays off: f1-rest fix test).
  const bare = offThenConfig({ ok: false, status: 401 });
  assert.equal(bare.state.phase, "signed_out");
  assert.equal(bare.state.reason, "signed_out");
  const forbidden = offThenConfig({ ok: false, status: 403, body: { code: "app_access_off" } });
  assert.equal(forbidden.state.phase, "signed_out");
  assert.equal(forbidden.state.reason, "app_access_off");
  assert.equal(timerOf(forbidden.effects, "recheck"), undefined);
  // Late timers do nothing after it; a new start (signed in again) works.
  assert.equal(run(forbidden.state, { type: "timer", name: "recheck" }).effects.length, 0);
  assert.ok(effectOf(run(forbidden.state, { type: "start", stored: null }).effects, "fetch_ticket"));
  // 403 `consent_required` → the terms screen, as on the ticket call; accepting takes a new ticket.
  const consent = offThenConfig({ ok: false, status: 403, body: { code: "consent_required" } });
  assert.equal(consent.state.phase, "consent_required");
  assert.ok(consent.effects.some((e) => e.type === "notify" && e.note.kind === "consent_required"));
  assert.ok(effectOf(run(consent.state, { type: "consent_accepted" }).effects, "fetch_ticket"));
  // 426 → update screen.
  assert.equal(offThenConfig({ ok: false, status: 426, body: { code: "update_required" } }).state.phase, "update_required");
  // Unchanged: network errors and 5xx keep rechecking.
  for (const status of [0, 500, 502, 429]) {
    const r = offThenConfig({ ok: false, status });
    assert.equal(r.state.phase, "off", String(status));
    assert.equal(timerOf(r.effects, "recheck"), 15 * 60_000);
  }
});

test("rest: client — 4403, then the session is revoked: the config recheck signs out and stops", async () => {
  const { server, client, kinds } = await started();
  server.enabled = false;
  server.closeAll(4403, "live_off");
  await settle(60);
  assert.equal(client.status.phase, "off");
  server.configQueue.push({ ok: false, status: 401, body: { code: "session_revoked" } });
  await advance(server, 15 * 60_000, 60_000);
  assert.equal(server.configCalls, 1);
  assert.equal(client.status.phase, "signed_out");
  assert.equal(client.status.reason, "session_revoked");
  assert.deepEqual(kinds("signed_out"), [{ kind: "signed_out", code: "session_revoked" }]);
  assert.equal(server.clock.pending().length, 0, "no timer left");
  await advance(server, 45 * 60_000, 60_000);
  assert.equal(server.configCalls, 1);
  assert.equal(server.ticketCalls, 1);
});

test("rest: typing history is cleared on stop, on a reconnect, and once an entry is older than the 2 s gap", () => {
  const typing = (s: LiveState, room: string, now: number, state: "on" | "off" = "on") => run(s, { type: "typing", room, state }, now);
  const sentTyping = (fx: LiveEffect[]) => fx.some((e) => e.type === "send" && e.frame.op === "typing");
  let s = connect(initialState(CLIENT));
  s = typing(s, "g12", 0).state;
  s = typing(s, "a7", 1_000).state;
  assert.deepEqual(Object.keys(s.typingAt).sort(), ["a7", "g12"]);
  // Stale: at 2.5 s g12 (2.5 s old) is dropped, a7 (1.5 s old) is kept; t5 is new.
  s = typing(s, "t5", 2_500).state;
  assert.deepEqual(Object.keys(s.typingAt).sort(), ["a7", "t5"]);
  assert.equal(s.typingAt.t5, 2_500);
  // Many rooms over time never pile up: only the last 2 s stay.
  for (let i = 0; i < 50; i++) s = typing(s, `g${100 + i}`, 10_000 + i * 1_000).state;
  assert.ok(Object.keys(s.typingAt).length <= 2, JSON.stringify(s.typingAt));
  // Reconnect: the socket drops 0.5 s after an `on`; the new socket gets the next `on` at once.
  s = typing(s, "g12", 70_000).state;
  assert.equal(s.typingAt.g12, 70_000);
  const closed = run(s, { type: "socket_close", gen: s.sockGen, code: 1006 }, 70_100).state;
  assert.deepEqual(closed.typingAt, {});
  s = connect(closed, 70_200);
  assert.equal(s.phase, "replaying");
  const r = typing(s, "g12", 70_500);
  assert.ok(sentTyping(r.effects), "not held back by the old socket's history");
  // `wake` (reconnect at once) clears it too.
  const woke = run(r.state, { type: "wake" }, 70_600).state;
  assert.deepEqual(woke.typingAt, {});
  // Stop clears it.
  const stopped = run(r.state, { type: "stop" }, 70_600).state;
  assert.deepEqual(stopped.typingAt, {});
});

test("rest: client — typing `on` right after a reconnect goes out on the new socket", async () => {
  const { server, client } = await started();
  const first = server.last();
  assert.ok(first);
  client.typing("g12", "on");
  await settle(60);
  server.closeAll(1006);
  await settle(60);
  await advance(server, 1_000);
  const second = server.last();
  assert.ok(second && second !== first);
  assert.equal(client.status.phase, "synced");
  client.typing("g12", "on");
  await settle(60);
  assert.deepEqual(
    second.sent.filter((f) => f.op === "typing"),
    [{ op: "typing", room: "g12", state: "on" }],
  );
});

// ---- wave 2 fixes (portal-f1-rest review) ----

test("f1-rest fix: ticket and config read a refusal by one rule — only 401 or a session code signs out", () => {
  // [status, code, expected phase]. Same answer → same phase, whichever call got it.
  const cases: [number, string | undefined, string][] = [
    [401, "session_revoked", "signed_out"],
    [401, undefined, "signed_out"],
    [403, "session_expired", "signed_out"],
    [403, "session_revoked", "signed_out"],
    [403, "app_access_off", "signed_out"],
    [403, "member_inactive", "signed_out"],
    [403, "not_authenticated", "signed_out"],
    [403, "authentication_failed", "signed_out"],
    [403, "consent_required", "consent_required"],
    [403, "live_off", "off"],
    [403, "plan_no_app", "off"],
    [403, "something_new", "off"],
    [403, undefined, "off"],
    [426, "update_required", "update_required"],
  ];
  for (const [status, code, phase] of cases) {
    const result = { ok: false as const, status, ...(code ? { body: { code, detail: "x" } } : {}) };
    const label = `${status} ${code ?? "(no body)"}`;
    const byTicket = afterTicket(result);
    const byConfig = offThenConfig(result);
    assert.equal(byTicket.state.phase, phase, `ticket ${label}`);
    assert.equal(byConfig.state.phase, phase, `config ${label}`);
    const signedOut = (fx: LiveEffect[]) => fx.some((e) => e.type === "notify" && e.note.kind === "signed_out");
    assert.equal(signedOut(byTicket.effects), phase === "signed_out", `ticket note ${label}`);
    assert.equal(signedOut(byConfig.effects), phase === "signed_out", `config note ${label}`);
    if (phase === "off") {
      // Stay off with REST polling, recheck in 15 min, and show the server's code.
      for (const r of [byTicket, byConfig]) {
        assert.equal(r.state.reason, code ?? "live_off", label);
        assert.equal(timerOf(r.effects, "recheck"), 15 * 60_000, label);
        assert.equal(statusOf(r.state).transport, "rest", label);
      }
    }
  }
});

test("f1-rest fix: client — 4403, config recheck answers 403 live_off → stays off (no sign out), rechecks, comes back", async () => {
  const { server, client, kinds } = await started();
  server.enabled = false;
  server.closeAll(4403, "live_off");
  await settle(60);
  assert.equal(client.status.phase, "off");
  server.configQueue.push({ ok: false, status: 403, body: { code: "live_off", detail: "Live is off." } });
  await advance(server, 15 * 60_000, 60_000);
  assert.equal(server.configCalls, 1);
  assert.equal(client.status.phase, "off");
  assert.equal(client.status.transport, "rest");
  assert.equal(client.status.reason, "live_off");
  assert.deepEqual(kinds("signed_out"), []);
  server.enabled = true;
  await advance(server, 15 * 60_000, 60_000);
  assert.equal(server.configCalls, 2);
  assert.equal(client.status.phase, "synced");
});

test("f1-rest fix: config 200 `enabled: false` updates the shown reason (kept when the answer names none)", () => {
  const plan = offThenConfig({ ok: true, body: { enabled: false, reason: "plan", recheck_s: 600 } });
  assert.equal(plan.state.phase, "off");
  assert.equal(plan.state.reason, "plan");
  assert.equal(statusOf(plan.state).reason, "plan");
  assert.equal(timerOf(plan.effects, "recheck"), 600_000);
  // No reason (or a blank one) in the answer, or a network error: the earlier reason stays.
  assert.equal(offThenConfig({ ok: true, body: { enabled: false } }).state.reason, "company_off");
  assert.equal(offThenConfig({ ok: true, body: { enabled: false, reason: " " } }).state.reason, "company_off");
  assert.equal(offThenConfig({ ok: false, status: 0 }).state.reason, "company_off");
});

test("f1-rest fix: typing `off` keeps the last `on` time, so an `on` inside the server's 2 s window is not sent", () => {
  const sent = (fx: LiveEffect[]) =>
    fx.flatMap((e) => (e.type === "send" && e.frame.op === "typing" ? [(e.frame as { state: string }).state] : []));
  let s = connect(initialState(CLIENT));
  let r = run(s, { type: "typing", room: "g12", state: "on" }, 0);
  assert.deepEqual(sent(r.effects), ["on"]);
  r = run(r.state, { type: "typing", room: "g12", state: "off" }, 500);
  assert.deepEqual(sent(r.effects), ["off"], "`off` always goes out");
  assert.equal(r.state.typingAt.g12, 0, "last `on` kept");
  r = run(r.state, { type: "typing", room: "g12", state: "on" }, 1_000);
  assert.deepEqual(sent(r.effects), [], "server would drop it (§3.12)");
  r = run(r.state, { type: "typing", room: "g12", state: "on" }, 2_000);
  assert.deepEqual(sent(r.effects), ["on"]);
  assert.equal(r.state.typingAt.g12, 2_000);
  // `off` for a room with no recent `on` still goes out and adds nothing to the map.
  s = run(r.state, { type: "typing", room: "a7", state: "off" }, 2_100).state;
  assert.equal(s.typingAt.a7, undefined);
});
