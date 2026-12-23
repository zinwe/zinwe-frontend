/**
 * v1.7 CHAT-02 (F2) and BE-04 (F10) pure logic: which dashboard part an event concerns (live/topics.ts), the typing line,
 * what the composer sends while typing, the "Reconnecting…" rule, the poll rate, and the phone quiet-hours helpers.
 * The hub itself (hooks, sockets) is checked in the browser (reports/shots-f2f10); here the real LiveClient runs
 * against the fake server and its notes go through the same functions the hub uses.
 * Run: npm test.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { LiveClient } from "../src/lib/live/client.ts";
import { FakeLiveServer, settle } from "../src/lib/live/fakeServer.ts";
import { pollIntervalMs, STRETCHED_POLL_MS, type LiveNote } from "../src/lib/live/machine.ts";
import {
  adminRoom,
  adminTopic,
  deletedAdminLine,
  EMPTY_TYPING,
  groupRoom,
  groupTopic,
  NOT_TYPING,
  showReconnecting,
  taskRoom,
  taskTopic,
  topicsOf,
  touches,
  visibleBarId,
  TOPIC_FEED,
  TOPIC_LIST,
  TOPIC_PREFS,
  TOPIC_SETTINGS,
  TOPIC_TASKS,
  typingApply,
  typingNames,
  typingNextExpiry,
  typingStep,
  typingSweep,
  typingText,
  TYPING_REFRESH_MS,
} from "../src/dashboard/live/topics.ts";
import { createThrottle, FEED_STRETCH_MS, RELOAD_GAP_MS, RELOAD_JITTER_MS, reloadVerdict, SETTLE_MS, staggerMs, stretchedMs, type Clock } from "../src/dashboard/live/throttle.ts";
import { applyPatch, clock12, daysOffText, halfHours, quietPatch, quietSummary, QUIET_CHOICES, withCurrent } from "../src/dashboard/features/phoneNotify.ts";
import type { PushSettings } from "../src/lib/api/push.ts";

// ---------- events → topics ----------

test("topics: group chat events reach the list and that group's thread", () => {
  for (const type of ["chat.message.new", "chat.message.edited", "chat.message.deleted", "chat.read", "chat.conversation.removed"]) {
    const t = topicsOf(type, { conversation_id: 12 });
    assert.ok(t.includes(TOPIC_LIST), type);
    assert.ok(t.includes(groupTopic(12)), type);
  }
  assert.ok(topicsOf("chat.message.new", { conversation_id: 12 }).includes(TOPIC_FEED), "a new line is a bell item");
  assert.ok(!topicsOf("chat.message.edited", { conversation_id: 12 }).includes(TOPIC_FEED));
});

test("topics: a conversation upsert carries the snapshot or only ids (fetch: true) and finds the group", () => {
  assert.ok(topicsOf("chat.conversation.upsert", { conversation: { id: 9, name: "Ops" } }).includes(groupTopic(9)));
  assert.ok(topicsOf("chat.conversation.upsert", { conversation_id: 9 }).includes(groupTopic(9)));
  assert.ok(!topicsOf("chat.conversation.upsert", { conversation: { id: 9 } }).includes(TOPIC_PREFS));
});

test("topics: C47 A1 flags upsert and chat.prefs reach the owner's prefs; chat.settings the switches", () => {
  assert.ok(topicsOf("chat.conversation.upsert", { conversation: { id: 3 }, reason: "flags" }).includes(TOPIC_PREFS));
  assert.deepEqual(topicsOf("chat.prefs", { pins: ["p7"], muted: [], marked: [] }), [TOPIC_PREFS]);
  const s = topicsOf("chat.settings", { allow_member_dm: true, allow_files: true });
  assert.ok(s.includes(TOPIC_SETTINGS) && s.includes(TOPIC_LIST));
});

test("topics: admin chat events reach the list and that member's chat; deleted (C45) too", () => {
  for (const type of ["admin_chat.message.new", "admin_chat.message.updated", "admin_chat.message.deleted", "admin_chat.read"]) {
    const t = topicsOf(type, { member_id: 34 });
    assert.ok(t.includes(TOPIC_LIST), type);
    assert.ok(t.includes(adminTopic(34)), type);
  }
  assert.ok(topicsOf("admin_chat.message.new", { member_id: 34 }).includes(TOPIC_FEED));
  assert.ok(!topicsOf("admin_chat.read", { member_id: 34 }).includes(TOPIC_FEED));
});

test("topics: C45 deleted line is read out of the event, and nothing else is", () => {
  assert.deepEqual(deletedAdminLine("admin_chat.message.deleted", { member_id: 34, message_id: 501 }), { memberId: 34, messageId: 501 });
  assert.equal(deletedAdminLine("admin_chat.message.deleted", { member_id: 34 }), null);
  assert.equal(deletedAdminLine("admin_chat.message.new", { member_id: 34, message_id: 501 }), null);
  assert.equal(deletedAdminLine("admin_chat.message.deleted", null), null);
});

test("topics: task events reach the task lists, the bell and that task's thread", () => {
  const up = topicsOf("task.upsert", { task_id: 5, rev: 3 });
  assert.ok(up.includes(TOPIC_TASKS) && up.includes(TOPIC_FEED) && up.includes(taskTopic(5)));
  const placed = topicsOf("task.placed", { task_id: 5, board: "today", updated_at: "x" });
  assert.ok(placed.includes(TOPIC_TASKS) && !placed.includes(TOPIC_FEED));
  const chat = topicsOf("task.chat.message.new", { task_id: 5, line: {} });
  assert.ok(chat.includes(taskTopic(5)) && chat.includes(TOPIC_TASKS));
  assert.ok(topicsOf("task.chat.read", { task_id: 5 }).includes(taskTopic(5)));
});

test("topics: feed.changed refreshes the bell; unknown and non-owner events are ignored", () => {
  assert.deepEqual(topicsOf("feed.changed", { kinds: ["alert"] }), [TOPIC_FEED]);
  // v1.8 (U7): drive.changed now has its own topic (tests/v18-drive-b.test.ts); file.drive_job stays a driveStore note.
  for (const type of ["file.drive_job", "work.changed", "todo.upsert", "brand.new.thing"]) assert.deepEqual(topicsOf(type, { member_id: 1, task_id: 2 }), [], type);
  assert.deepEqual(topicsOf("chat.message.new", null), [TOPIC_LIST, TOPIC_FEED]);
  assert.deepEqual(topicsOf("chat.message.new", "junk"), [TOPIC_LIST, TOPIC_FEED]);
});

test("topics: touches() is an any-match, and rooms use the same ids as thread topics", () => {
  assert.equal(touches([groupTopic(1)], [TOPIC_LIST, groupTopic(1)]), true);
  assert.equal(touches([groupTopic(1)], [TOPIC_LIST, groupTopic(2)]), false);
  assert.equal(touches([], [TOPIC_LIST]), false);
  assert.equal(groupRoom(12), "g12");
  assert.equal(adminRoom(7), "a7");
  assert.equal(taskRoom(4), "t4");
  assert.equal(groupTopic(12), "chat:g12");
});

// ---------- typing line ----------

const KARAN = { kind: "member", member_id: 7, name: "Karan Mehta" };
const PRIYA = { kind: "member", member_id: 8, name: "Priya Rao" };

test("typing: on shows the first name until it expires; off removes at once; a refresh moves the expiry", () => {
  let s = typingApply(EMPTY_TYPING, { room: "g12", by: KARAN, state: "on", expiresIn: 6 }, 1_000);
  assert.deepEqual(typingNames(s, "g12", 1_000), ["Karan"]);
  assert.deepEqual(typingNames(s, "g12", 6_999), ["Karan"]);
  assert.deepEqual(typingNames(s, "g12", 7_000), [], "gone `expires_in` after the frame");
  assert.deepEqual(typingNames(s, "g99", 1_000), []);
  assert.deepEqual(typingNames(s, null, 1_000), []);
  s = typingApply(s, { room: "g12", by: KARAN, state: "on", expiresIn: 6 }, 5_000);
  assert.deepEqual(typingNames(s, "g12", 10_000), ["Karan"]);
  s = typingApply(s, { room: "g12", by: KARAN, state: "off", expiresIn: 6 }, 5_100);
  assert.deepEqual(typingNames(s, "g12", 5_100), []);
  assert.equal(typingApply(s, { room: "g12", by: KARAN, state: "off", expiresIn: 6 }, 5_200), s, "off for nobody changes nothing");
});

test("typing: two people, two rooms, never mutates the old state", () => {
  const a = typingApply(EMPTY_TYPING, { room: "g12", by: KARAN, state: "on", expiresIn: 6 }, 0);
  const b = typingApply(a, { room: "g12", by: PRIYA, state: "on", expiresIn: 6 }, 0);
  const c = typingApply(b, { room: "a7", by: KARAN, state: "on", expiresIn: 6 }, 0);
  assert.deepEqual(typingNames(a, "g12", 1), ["Karan"]);
  assert.deepEqual(typingNames(b, "g12", 1), ["Karan", "Priya"]);
  assert.deepEqual(typingNames(c, "a7", 1), ["Karan"]);
  assert.deepEqual(typingNames(c, "g12", 1), ["Karan", "Priya"]);
  const off = typingApply(c, { room: "a7", by: KARAN, state: "off", expiresIn: 6 }, 1);
  assert.deepEqual(Object.keys(off), ["g12"], "an emptied room is dropped");
});

test("typing: a missing or silly expires_in falls back to 6 s and is capped at 30 s", () => {
  const none = typingApply(EMPTY_TYPING, { room: "g1", by: KARAN, state: "on", expiresIn: Number.NaN }, 0);
  assert.deepEqual(typingNames(none, "g1", 5_999), ["Karan"]);
  assert.deepEqual(typingNames(none, "g1", 6_000), []);
  const big = typingApply(EMPTY_TYPING, { room: "g1", by: KARAN, state: "on", expiresIn: 9_999 }, 0);
  assert.deepEqual(typingNames(big, "g1", 29_999), ["Karan"]);
  assert.deepEqual(typingNames(big, "g1", 30_000), []);
});

test("typing: sweep drops what expired, keeps the same object when nothing did, and names the next expiry", () => {
  const a = typingApply(EMPTY_TYPING, { room: "g1", by: KARAN, state: "on", expiresIn: 2 }, 0);
  const b = typingApply(a, { room: "g1", by: PRIYA, state: "on", expiresIn: 6 }, 0);
  assert.equal(typingNextExpiry(b), 2_000);
  assert.equal(typingSweep(b, 1_000), b);
  const swept = typingSweep(b, 2_500);
  assert.deepEqual(typingNames(swept, "g1", 2_500), ["Priya"]);
  assert.equal(typingNextExpiry(swept), 6_000);
  assert.deepEqual(typingSweep(swept, 7_000), {});
  assert.equal(typingNextExpiry(EMPTY_TYPING), null);
});

test("typing: the line reads like the board (one, two, three, many)", () => {
  assert.equal(typingText([]), "");
  assert.equal(typingText(["Karan"]), "Karan is typing…");
  assert.equal(typingText(["Karan", "Priya"]), "Karan and Priya are typing…");
  assert.equal(typingText(["Karan", "Priya", "Asha"]), "Karan, Priya and Asha are typing…");
  assert.equal(typingText(["Karan", "Priya", "Asha", "Ravi", "Meena"]), "Karan, Priya and 3 others are typing…");
});

test("typing: a name with no letters falls back to Someone", () => {
  const s = typingApply(EMPTY_TYPING, { room: "g1", by: { kind: "member", member_id: 9, name: "  " }, state: "on", expiresIn: 6 }, 0);
  assert.deepEqual(typingNames(s, "g1", 1), ["Someone"]);
});

// ---------- what the composer sends ----------

test("typing sender: on at the first key, again after 4 s while typing, off when the text empties", () => {
  let sent = NOT_TYPING;
  const run = (room: string | null, has: boolean, now: number) => {
    const r = typingStep(sent, room, has, now);
    sent = r.next;
    return r.ops;
  };
  assert.deepEqual(run("g12", false, 0), [], "nothing typed: nothing sent");
  assert.deepEqual(run("g12", true, 100), [{ room: "g12", state: "on" }]);
  assert.deepEqual(run("g12", true, 1_000), [], "more keys inside 4 s: nothing");
  assert.deepEqual(run("g12", true, 100 + TYPING_REFRESH_MS - 1), []);
  assert.deepEqual(run("g12", true, 100 + TYPING_REFRESH_MS), [{ room: "g12", state: "on" }]);
  assert.deepEqual(run("g12", false, 5_000), [{ room: "g12", state: "off" }]);
  assert.deepEqual(run("g12", false, 5_100), [], "off once");
});

test("typing sender: leaving the room or the composer says off for the old room first", () => {
  let r = typingStep(NOT_TYPING, "g12", true, 0);
  assert.deepEqual(r.ops, [{ room: "g12", state: "on" }]);
  r = typingStep(r.next, "a7", true, 500);
  assert.deepEqual(r.ops, [
    { room: "g12", state: "off" },
    { room: "a7", state: "on" },
  ]);
  r = typingStep(r.next, null, false, 900);
  assert.deepEqual(r.ops, [{ room: "a7", state: "off" }]);
  assert.deepEqual(typingStep(r.next, null, true, 1_000).ops, [], "no room: never typing");
  assert.deepEqual(typingStep(NOT_TYPING, null, false, 0).ops, []);
});

// ---------- reconnecting bar + poll rate ----------

test("banner: only after it worked here and is down past the grace; never when live is off or old", () => {
  const down = { phase: "connecting", stretchPolls: false };
  assert.equal(showReconnecting(down, true), true);
  assert.equal(showReconnecting(down, false), false, "never synced in this tab (old server, or company off)");
  assert.equal(showReconnecting({ phase: "connecting", stretchPolls: true }, true), false, "inside the 20 s grace");
  assert.equal(showReconnecting({ phase: "synced", stretchPolls: true }, true), false);
  assert.equal(showReconnecting({ phase: "off", stretchPolls: false }, true), false, "switched off by the server");
  assert.equal(showReconnecting({ phase: "signed_out", stretchPolls: false }, true), false);
  assert.equal(showReconnecting({ phase: "waiting", stretchPolls: false }, true), true);
});

test("polls: 5 min while healthy, today's rate when not, never faster than today's", () => {
  assert.equal(pollIntervalMs(15_000, { stretchPolls: true }), STRETCHED_POLL_MS);
  assert.equal(pollIntervalMs(15_000, { stretchPolls: false }), 15_000);
  assert.equal(pollIntervalMs(4_000, { stretchPolls: true }), STRETCHED_POLL_MS);
  assert.equal(pollIntervalMs(60 * 60_000, { stretchPolls: true }), 60 * 60_000);
});

// ---------- the real client → the same functions the hub uses ----------

function wire() {
  const server = new FakeLiveServer({ subject: "o12" });
  const client = new LiveClient(server.deps(), { app: "web", version: "1.7.0" });
  const notes: LiveNote[] = [];
  client.on((n) => notes.push(n));
  const topics = () =>
    notes.flatMap((n) => (n.kind === "event" ? [topicsOf(n.event.type, n.event.data)] : []));
  return { server, client, notes, topics };
}

test("hub path: a server event arrives as a note and maps to the open thread's topic", async () => {
  const { server, client, topics } = wire();
  client.start();
  await settle(60);
  server.emit("chat.message.new", { conversation_id: 12, kind: "group", line: { id: 1 }, client_ref: null });
  server.emit("admin_chat.message.deleted", { member_id: 34, message_id: 501 });
  server.emit("task.upsert", { task_id: 5, rev: 2, reason: "edited", actor: {}, task: {} });
  server.emit("chat.prefs", { pins: [], muted: [], marked: [] });
  server.emit("mystery.event", { x: 1 });
  await settle(60);
  const all = topics();
  assert.equal(all.length, 5);
  assert.ok(touches([groupTopic(12)], all[0]));
  assert.ok(touches([adminTopic(34)], all[1]));
  assert.ok(touches([taskTopic(5)], all[2]));
  assert.ok(touches([TOPIC_PREFS], all[3]));
  assert.deepEqual(all[4], []);
});

test("hub path: typing frames from the socket fill the typing store and the line text", async () => {
  const { server, client, notes } = wire();
  client.start();
  await settle(60);
  server.last()?.push({ t: "typing", room: "g12", by: { kind: "member", member_id: 7, name: "Karan Mehta" }, state: "on", expires_in: 6 });
  await settle(60);
  let state = EMPTY_TYPING;
  for (const n of notes) {
    if (n.kind === "typing") state = typingApply(state, { room: n.room, by: n.by, state: n.state, expiresIn: n.expiresIn }, 1_000);
  }
  assert.equal(typingText(typingNames(state, "g12", 1_500)), "Karan is typing…");
});

test("hub path: a long poll answers events too, so a tab without sockets still maps them", async () => {
  const server = new FakeLiveServer({ transport: "poll" });
  const client = new LiveClient(server.deps(), { app: "web", version: "1.7.0" });
  const types: string[] = [];
  client.on((n) => {
    if (n.kind === "event") types.push(...topicsOf(n.event.type, n.event.data));
  });
  client.start();
  await settle(60);
  server.emit("admin_chat.read", { member_id: 3, side: "member", state: "read", ids: [1], at: "x" });
  await settle(60);
  assert.ok(types.includes(adminTopic(3)));
});

// ---------- phone quiet hours (F10) ----------

const BASE: PushSettings = {
  enabled: true,
  kinds: { chat: true, task: true, approval: true, alert: true },
  quiet: { mode: "off", start: "20:00", end: "08:00" },
  preview: true,
};

test("phone: 12-hour clock text and the half-hour list", () => {
  assert.equal(clock12("00:00"), "12:00 AM");
  assert.equal(clock12("08:30"), "8:30 AM");
  assert.equal(clock12("12:00"), "12:00 PM");
  assert.equal(clock12("20:00"), "8:00 PM");
  assert.equal(clock12("23:30"), "11:30 PM");
  assert.equal(clock12("junk"), "junk");
  const list = halfHours();
  assert.equal(list.length, 48);
  assert.deepEqual(list[0], { value: "00:00", label: "12:00 AM" });
  assert.deepEqual(list[41], { value: "20:30", label: "8:30 PM" });
  assert.deepEqual(list[47], { value: "23:30", label: "11:30 PM" });
});

test("phone: a saved time off the half-hour grid stays selectable, in order", () => {
  const opts = withCurrent(halfHours(), "20:15");
  assert.equal(opts.length, 49);
  const i = opts.findIndex((o) => o.value === "20:15");
  assert.equal(opts[i - 1].value, "20:00");
  assert.equal(opts[i + 1].value, "20:30");
  assert.equal(opts[i].label, "8:15 PM");
  assert.equal(withCurrent(halfHours(), "20:00").length, 48);
  assert.equal(withCurrent(halfHours(), "nonsense").length, 48);
});

test("phone: switching to custom sends the times, the other modes only the mode", () => {
  assert.deepEqual(quietPatch(BASE.quiet, "custom"), { quiet: { mode: "custom", start: "20:00", end: "08:00" } });
  assert.deepEqual(quietPatch({ mode: "off", start: "", end: "x" }, "custom"), { quiet: { mode: "custom", start: "20:00", end: "08:00" } });
  assert.deepEqual(quietPatch({ mode: "custom", start: "22:00", end: "06:30" }, "custom"), { quiet: { mode: "custom", start: "22:00", end: "06:30" } });
  assert.deepEqual(quietPatch({ mode: "custom", start: "22:00", end: "06:30" }, "work_hours"), { quiet: { mode: "work_hours" } });
  assert.deepEqual(quietPatch(BASE.quiet, "off"), { quiet: { mode: "off" } });
});

test("phone: the three choices and the line under them match the board", () => {
  assert.deepEqual(
    QUIET_CHOICES.map((c) => c.label),
    ["Off", "Outside work hours", "Custom times"],
  );
  assert.deepEqual(
    QUIET_CHOICES.map((c) => c.value),
    ["off", "work_hours", "custom"],
  );
  assert.deepEqual(quietSummary(BASE.quiet), { text: "Off. Your phone rings for everything that is switched on above.", rings: false });
  assert.deepEqual(quietSummary({ mode: "custom", start: "20:00", end: "08:00" }), { text: "Quiet from 8:00 PM to 8:00 AM, every day.", rings: true });
  assert.equal(quietSummary({ mode: "work_hours", start: "20:00", end: "08:00" }).rings, true);
});

test("phone: applyPatch shows a change before the server answers and never drops a field", () => {
  const next = applyPatch(BASE, { quiet: { mode: "custom", start: "21:00" } });
  assert.deepEqual(next.quiet, { mode: "custom", start: "21:00", end: "08:00" });
  assert.equal(next.preview, true);
  assert.deepEqual(next.kinds, BASE.kinds);
  assert.equal(applyPatch(BASE, { preview: false }).preview, false);
  assert.deepEqual(applyPatch(BASE, {}), BASE);
  assert.equal(BASE.quiet.mode, "off", "the old object is not changed");
});


// ---------- wave 7 (F2/F10 fixer) ----------

/** A fake clock: timers run when `advance` passes them. */
function fakeClock(): Clock & { advance: (ms: number) => void; time: () => number } {
  let t = 1_000_000;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    time: () => t,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimer: (h) => void timers.delete(h as number),
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        t = due[1].at;
        timers.delete(due[0]);
        due[1].fn();
      }
      t = end;
    },
  };
}

test("throttle: the first call runs at once, a burst collapses into one trailing run a gap later", () => {
  const clock = fakeClock();
  let runs = 0;
  const th = createThrottle(() => runs++, RELOAD_GAP_MS, clock);
  th.call();
  assert.equal(runs, 1, "leading");
  for (let i = 0; i < 50; i++) {
    clock.advance(20); // an event every 20 ms for a second: the old 150 ms debounce would never fire
    th.call();
  }
  assert.ok(runs >= 2 && runs <= 3, `leading + about one a second, not 50, got ${runs}`);
  clock.advance(RELOAD_GAP_MS);
  const settled = runs;
  assert.ok(settled >= 2 && settled <= 3, "the burst's trailing run happened, nothing starved");
  clock.advance(10_000);
  assert.equal(runs, settled, "no extra runs once the burst ends");
});

test("throttle: an event storm of 10 per second runs about once a second, never 6 a second", () => {
  const clock = fakeClock();
  let runs = 0;
  const th = createThrottle(() => runs++, RELOAD_GAP_MS, clock);
  for (let i = 0; i < 100; i++) {
    th.call();
    clock.advance(100); // 10 s at 10 events/s
  }
  clock.advance(RELOAD_GAP_MS);
  assert.ok(runs >= 9 && runs <= 12, `about one a second, got ${runs}`);
});

test("throttle: a single event after a quiet spell is not delayed; cancel drops the booked run", () => {
  const clock = fakeClock();
  let runs = 0;
  const th = createThrottle(() => runs++, RELOAD_GAP_MS, clock);
  th.call();
  clock.advance(5000);
  th.call();
  assert.equal(runs, 2, "no wait after a quiet spell");
  th.call();
  th.cancel();
  clock.advance(5000);
  assert.equal(runs, 2, "cancelled");
});

test("reconnect: a hook that just loaded is skipped for synced and reload; the tab's first synced is skipped", () => {
  const watched = [TOPIC_LIST];
  assert.equal(reloadVerdict({ kind: "synced", replayed: 0 }, { watched, sinceRunMs: 500, firstSynced: false }), "skip");
  assert.equal(reloadVerdict({ kind: "reload", reason: "fresh" }, { watched, sinceRunMs: SETTLE_MS - 1, firstSynced: true }), "skip");
  assert.equal(reloadVerdict({ kind: "synced", replayed: 0 }, { watched, sinceRunMs: 60_000, firstSynced: true }), "skip", "first synced of the tab");
});

test("reconnect: after a real drop only the count-bearing hooks reload on synced; a resync reloads everything that did not just run", () => {
  const old = SETTLE_MS + 1;
  for (const topic of [TOPIC_LIST, TOPIC_TASKS, TOPIC_FEED]) {
    assert.equal(reloadVerdict({ kind: "synced", replayed: 3 }, { watched: [topic], sinceRunMs: old, firstSynced: false }), "stagger", topic);
  }
  assert.equal(reloadVerdict({ kind: "synced", replayed: 3 }, { watched: [adminTopic(1)], sinceRunMs: old, firstSynced: false }), "skip", "a thread was reloaded by its replayed events");
  assert.equal(reloadVerdict({ kind: "reload", reason: "cursor_too_old" }, { watched: [adminTopic(1)], sinceRunMs: old, firstSynced: false }), "stagger");
});

test("reconnect: stagger spreads reloads over the jitter window and never exceeds it", () => {
  assert.equal(staggerMs(0), 0);
  assert.ok(staggerMs(0.5) > 0 && staggerMs(0.5) < RELOAD_JITTER_MS);
  assert.ok(staggerMs(1) <= RELOAD_JITTER_MS);
  assert.equal(staggerMs(-3), 0);
});

test("stretch: the shell poll caps (bell 2 min), `false` keeps today's rate (PC presence), unhealthy goes back", () => {
  assert.equal(stretchedMs(60_000, { stretchPolls: true }), STRETCHED_POLL_MS);
  assert.equal(stretchedMs(60_000, { stretchPolls: true }, FEED_STRETCH_MS), FEED_STRETCH_MS);
  assert.equal(stretchedMs(30_000, { stretchPolls: true }, FEED_STRETCH_MS), FEED_STRETCH_MS);
  assert.equal(stretchedMs(60_000, { stretchPolls: true }, false), 60_000, "members list: presence has no event");
  assert.equal(stretchedMs(15_000, { stretchPolls: false }, FEED_STRETCH_MS), 15_000);
  assert.equal(stretchedMs(60_000, { stretchPolls: true }, 10 * 60_000), STRETCHED_POLL_MS, "never above the 5 min safety poll");
  assert.ok(FEED_STRETCH_MS < STRETCHED_POLL_MS);
});

test("typing sender with an empty text sends nothing: a prefilled draft is not typing", () => {
  // The composer passes "" until the first key press, so the pure step sees `has = false` and sends no `on`.
  assert.deepEqual(typingStep(NOT_TYPING, adminRoom(4), false, 1000).ops, []);
  const first = typingStep(NOT_TYPING, adminRoom(4), true, 1000);
  assert.deepEqual(first.ops, [{ room: "a4", state: "on" }]);
});

test("bars: one Reconnecting bar shows: the Chat page's, else the first docked window", () => {
  assert.equal(visibleBarId([]), null);
  assert.equal(visibleBarId([{ id: "w1", main: false }, { id: "w2", main: false }]), "w1");
  assert.equal(visibleBarId([{ id: "w1", main: false }, { id: "page", main: true }, { id: "w2", main: false }]), "page");
});

test("quiet sentence names the real hours and days off, as the board does", () => {
  const work = { mode: "work_hours", start: "20:00", end: "08:00" } as const;
  assert.deepEqual(quietSummary(work, { days: "1111110", start: "09:00", end: "18:00" }), {
    text: "Quiet outside your work hours: before 9:00 AM, after 6:00 PM, and on Sundays.",
    rings: true,
  });
  assert.equal(quietSummary(work, { days: "1111100", start: "10:00", end: "19:00" }).text, "Quiet outside your work hours: before 10:00 AM, after 7:00 PM, and on Saturdays and Sundays.");
  assert.equal(quietSummary(work, { days: "1111111", start: "09:00", end: "18:00" }).text, "Quiet outside your work hours: before 9:00 AM, after 6:00 PM.");
  assert.equal(quietSummary(work, null).text, "Quiet outside your work hours, and on days off.");
  assert.equal(quietSummary(work, { days: "1111110", start: "bad", end: "18:00" }).text, "Quiet outside your work hours, and on days off.");
  assert.equal(daysOffText("0111110"), "Mondays and Sundays");
  assert.equal(daysOffText("1110011"), "Thursdays and Fridays");
  assert.equal(daysOffText("0000000"), "");
});

test("quiet sentence: 'Needs you alerts still ring' only while that switch is on", () => {
  const custom = { mode: "custom", start: "20:00", end: "08:00" } as const;
  assert.equal(quietSummary(custom, null, true).rings, true);
  assert.equal(quietSummary(custom, null, false).rings, false);
  assert.equal(quietSummary({ mode: "work_hours", start: "", end: "" }, null, false).rings, false);
});

// An old backend: POST /api/live/ticket/ answers 404 (or 405). That is "no live here": off, one recheck in 15 min.
test("client: ticket 404 / 405 (old backend) → off with the 15-min recheck, not a retry loop", async () => {
  for (const status of [404, 405]) {
    const { server, client } = wire();
    server.ticketQueue.push({ ok: false, status, body: { detail: "Not found." } });
    client.start();
    await settle(200);
    assert.equal(client.status.phase, "off", String(status));
    assert.equal(client.status.transport, "rest");
    assert.equal(client.status.stretchPolls, false, "polls keep today's rate");
    assert.equal(server.ticketCalls, 1, "one ticket call, not one every 30 s");
    client.stop();
  }
});
