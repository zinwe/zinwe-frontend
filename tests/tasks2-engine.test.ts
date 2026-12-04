/**
 * Team tasks v1.4 — the engine's sentences, buttons, lanes and quick-add parsing (src/dashboard/tasks2/engine.ts).
 * Run: npm test (node --test; Node strips the types, the engine has no runtime imports).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TeamTaskJson } from "../src/lib/api/teamTasks.ts";
import { buildDirectory, dueOf, happen, journey, laneOf, personState, qaParse, toTask } from "../src/dashboard/tasks2/engine.ts";

const NOW = new Date(2026, 10, 7, 15, 0, 0).getTime(); // Sat 7 Nov 2026, 3:00 PM
const at = (d: number, h: number, m = 0) => new Date(2026, 10, 7 + d, h, m).toISOString();

const members = [
  { id: 4, name: "Priya Nair", role: "designer" as const, is_active: true, device: null },
  { id: 7, name: "Karan Malhotra", role: "developer" as const, is_active: true, device: null },
  { id: 9, name: "Emily Carter", role: "designer" as const, is_active: true, device: null },
  { id: 12, name: "Jake Thompson", role: "developer" as const, is_active: true, device: { hostname: "KC", last_seen_at: at(0, 8, 34), is_online: false } },
];
const dir = buildDirectory(members as never, [{ id: 3, name: "Design", member_ids: [4, 9] }], [], "Ananya Rao");

function task(o: Partial<TeamTaskJson> & { people?: TeamTaskJson["people"] }): TeamTaskJson {
  return {
    id: 1,
    title: "A task",
    note: "",
    due_at: at(0, 18),
    priority: "normal",
    status: "sent",
    mode: "all",
    in_order: false,
    repeat: "",
    next_on: null,
    group_id: null,
    steps: [],
    activity: [{ at: at(0, 8, 34), by: "owner", action: "created", note: "" }],
    created_at: at(0, 8, 34),
    updated_at: at(0, 8, 34),
    people: [{ member_id: 12, name: "Jake Thompson", state: "sent", steps_total: 0, steps_done: 0, seen_at: null, done_at: null }],
    ...o,
  };
}
const person = (id: number, name: string, state: string, extra: object = {}) =>
  ({ member_id: id, name, state, steps_total: 0, steps_done: 0, seen_at: at(-2, 9, 30), done_at: null, ...extra }) as NonNullable<TeamTaskJson["people"]>[number];
const H = (raw: TeamTaskJson) => happen(toTask(raw, dir, NOW), dir, NOW);

test("sent, not seen, PC offline: the offline sentence, the email line and Nudge", () => {
  const h = H(task({}));
  assert.equal(h.text, "Not seen yet. Jake’s PC has been offline since 8:34 AM.");
  assert.ok(h.sub.some((s) => s.startsWith("A copy went to Jake’s email")));
  assert.deepEqual(h.btns.map((b) => b.label), ["Nudge"]);
});

test("seen, not started", () => {
  const h = H(task({ status: "seen", due_at: at(1, 18), people: [person(4, "Priya Nair", "seen", { seen_at: at(0, 8, 40) })] }));
  assert.equal(h.text, "Priya saw it at 8:40 AM but hasn’t started.");
  assert.equal(h.btns[0].label, "Nudge");
});

test("team relay: whose turn it is, Nudge that person, people words", () => {
  const raw = task({
    status: "progress",
    in_order: true,
    people: [person(4, "Priya Nair", "done"), person(7, "Karan Malhotra", "progress"), person(9, "Emily Carter", "seen")],
    steps: [
      { id: 1, title: "Write the page copy", done: true, owner_id: 4, done_by_id: 4, done_at: at(-1, 10, 2) },
      { id: 2, title: "Pick the hero images", done: true, owner_id: 4, done_by_id: 4, done_at: at(0, 11, 40) },
      { id: 3, title: "Build the hero section", done: false, owner_id: 7 },
      { id: 4, title: "Connect the signup form", done: false, owner_id: 7 },
      { id: 5, title: "Check it on phones", done: false, owner_id: 9 },
      { id: 6, title: "Final check with Ananya", done: false, owner_id: 9 },
    ],
  });
  const t = toTask(raw, dir, NOW);
  const h = happen(t, dir, NOW);
  assert.equal(h.text, "Karan’s turn: step 3 of 6, Build the hero section.");
  assert.equal(h.btns[0].label, "Nudge Karan");
  assert.equal(personState(t, "m4", dir).word, "Done");
  assert.equal(personState(t, "m7", dir).word, "Their turn");
  assert.equal(personState(t, "m9", dir).word, "Waits for Karan");
  assert.deepEqual(journey(t, dir, NOW).map((j) => j.label), ["Sent", "Seen 3/3", "Working", "Done 1/3", "Your OK"]);
  // Member side (Windows wording)
  assert.equal(happen(t, dir, NOW, "member", "m7", "Ananya").btns[0].label, "Tick step 3");
  assert.equal(happen(t, dir, NOW, "member", "m9", "Ananya").text, "Waits for Karan: step 3 (Build the hero section).");
});

test("needs help: the quote and Reply", () => {
  const h = H(task({ status: "help", help_note: "Which hero image, A or B?", people: [person(9, "Emily Carter", "help")] }));
  assert.equal(h.text, "Emily needs help: “Which hero image, A or B?”");
  assert.deepEqual(h.btns.map((b) => [b.label, b.pri]), [["Reply", true]]);
});

test("can't do it: Reassign + Reply, a Needs you lane", () => {
  const raw = task({ status: "cantdo", cantdo_note: "No admin access to the server.", people: [person(12, "Jake Thompson", "cantdo")] });
  const h = H(raw);
  assert.equal(h.text, "Jake can’t do it: “No admin access to the server.”");
  assert.deepEqual(h.btns.map((b) => b.label), ["Reassign", "Reply"]);
  assert.equal(laneOf(toTask(raw, dir, NOW), NOW), "needs");
});

test("everyone done: Approve + Reopen…", () => {
  const h = H(task({ status: "review", people: [person(4, "Priya Nair", "done"), person(9, "Emily Carter", "done")] }));
  assert.equal(h.text, "Everyone is done. Check the work and give your OK.");
  assert.deepEqual(h.btns.map((b) => b.label), ["Approve", "Reopen…"]);
});

test("late: the day count, Nudge + Move due date, the Late lane", () => {
  const raw = task({ status: "seen", due_at: at(-1, 18), people: [person(12, "Jake Thompson", "seen")] });
  const t = toTask(raw, dir, NOW);
  assert.equal(dueOf(t, NOW).chip, "1 day late");
  assert.equal(happen(t, dir, NOW).text, "1 day late. Jake hasn’t started.");
  assert.deepEqual(happen(t, dir, NOW).btns.map((b) => b.label), ["Nudge", "Move due date"]);
  assert.equal(laneOf(t, NOW), "late");
});

test("nudged in the last hour: a disabled Nudged button", () => {
  const h = H(task({ status: "seen", nudged_at: at(0, 14, 30), people: [person(12, "Jake Thompson", "seen")] }));
  assert.ok(h.btns.some((b) => b.label === "Nudged" && b.off));
});

test("approved, cancelled, reopened, repeat", () => {
  const ok = H(task({ status: "approved", activity: [{ at: at(-2, 15), by: "owner", action: "created", note: "" }, { at: at(-1, 16, 10), by: "owner", action: "approved", note: "" }], created_at: at(-2, 15) }));
  assert.match(ok.text, /^You approved it Fri 6 Nov, 4:10 PM\. 1 day, 1 person\.$/);
  assert.equal(ok.btns[0].label, "Reopen");
  const gone = H(task({ status: "cancelled", activity: [{ at: at(0, 9), by: "owner", action: "cancelled", note: "" }] }));
  assert.equal(gone.btns[0].label, "Restore");
  const again = H(task({ status: "progress", reopen_note: "Use the new orange.", repeat: "month", next_on: "2026-12-01", people: [person(4, "Priya Nair", "progress")] }));
  assert.ok(again.sub.includes("You reopened it: “Use the new orange.”"));
  assert.ok(again.sub.some((s) => s.startsWith("Repeats every month · next on Tue 1 Dec")));
});

test("an older backend's task (no people) still reads as one person", () => {
  const raw = task({ people: undefined, member_id: 12, member_name: "Jake Thompson", status: "progress" });
  const t = toTask(raw, dir, NOW);
  assert.deepEqual(t.people, ["m12"]);
  assert.equal(happen(t, dir, NOW).text, "Jake is on it.");
});

test("quick add: @name, date words, time and !", () => {
  const p = qaParse("Send the October invoices @Priya tomorrow 5pm !", dir, NOW);
  assert.equal(p.title, "Send the October invoices");
  assert.deepEqual(p.keys, ["m4"]);
  assert.deepEqual(p.due, { d: 1, time: "5:00 PM" });
  assert.equal(p.high, true);
  const g = qaParse("Fix the printer @Design fri", dir, NOW);
  assert.deepEqual(g.keys, ["m4", "m9"]);
  assert.equal(g.due.d, 6);
  assert.equal(qaParse("Call them @Pr", dir, NOW).atFrag, "pr");
});

// ---- v1.6: D2 task order (TASK-01) and undo (TASK-03) ----

import { byNewest, laneCompare, monoNow, undoLabel, undoLeftMs } from "../src/dashboard/tasks2/engine.ts";

test("D2: non-Done lanes sort newest created first, ties by id desc", () => {
  const a = toTask(task({ id: 1, created_at: at(-3, 9) }), dir, NOW);
  const b = toTask(task({ id: 2, created_at: at(-1, 9) }), dir, NOW);
  const c = toTask(task({ id: 3, created_at: at(-1, 9) }), dir, NOW);
  assert.deepEqual([a, b, c].sort(byNewest).map((t) => t.id), [3, 2, 1]);
  assert.deepEqual([a, b, c].sort(laneCompare("later")).map((t) => t.id), [3, 2, 1]);
  // the due date no longer decides: the oldest task with the earliest due comes last
  const early = toTask(task({ id: 4, created_at: at(-9, 9), due_at: at(0, 9) }), dir, NOW);
  const late = toTask(task({ id: 5, created_at: at(-1, 9), due_at: at(9, 9) }), dir, NOW);
  assert.deepEqual([early, late].sort(laneCompare("today")).map((t) => t.id), [5, 4]);
});

test("D2: the Done lane keeps latest finished first (ties by id desc)", () => {
  const done = (id: number, h: number) =>
    toTask(task({ id, status: "approved", updated_at: at(0, h), activity: [{ at: at(0, h), by: "owner", action: "approved", note: "" }] }), dir, NOW);
  const rows = [done(1, 9), done(2, 12), done(3, 12), done(4, 10)];
  assert.deepEqual(rows.sort(laneCompare("done")).map((t) => t.id), [3, 2, 4, 1]);
});

const withUndo = (secondsLeft: number | null) =>
  toTask(task({ id: 7, status: "approved", my_undo: secondsLeft === null ? null : { activity_id: 9921, action: "approve", until: at(0, 15, 5), seconds_left: secondsLeft } }), dir, NOW);

test("undoLeftMs: counts down from the server's seconds_left on the monotonic clock", () => {
  const t = withUndo(299);
  const start = monoNow();
  const left = undoLeftMs(t, start);
  assert.ok(left <= 299_000 && left > 298_000, `about 299 s left, got ${left}`);
  assert.equal(undoLeftMs(t, start + 120_000) > 178_000, true);
  assert.equal(undoLeftMs(t, start + 299_001 + 1000), 0, "past the window: 0");
  assert.equal(undoLeftMs(t, start + 10 ** 9), 0);
  assert.equal(t.myUndo?.activityId, 9921);
});

test("undoLeftMs: 0 when the backend has no my_undo, when it is null, or when seconds_left is 0", () => {
  assert.equal(undoLeftMs(toTask(task({ id: 8, status: "approved" }), dir, NOW)), 0);
  assert.equal(undoLeftMs(withUndo(null)), 0);
  assert.equal(withUndo(0).myUndo, null);
  assert.equal(withUndo(null).rev, 0);
});

test("undoLeftMs: a full 5:00 window reads 5:00, then 4:59 a second later", () => {
  const t = withUndo(300);
  const start = monoNow();
  assert.equal(undoLabel(undoLeftMs(t, start)), "Undo 5:00");
  assert.equal(undoLabel(undoLeftMs(t, start + 1000)), "Undo 4:59");
});

test("undoLabel: m:ss, rounded up, never negative", () => {
  assert.equal(undoLabel(252_000), "Undo 4:12");
  assert.equal(undoLabel(59_001), "Undo 1:00");
  assert.equal(undoLabel(5_000), "Undo 0:05");
  assert.equal(undoLabel(1), "Undo 0:01");
  assert.equal(undoLabel(0), "Undo 0:00");
  assert.equal(undoLabel(-500), "Undo 0:00");
});

test("an undone approval no longer counts as approved or reopened in the journey; the row reads in words", () => {
  const raw = task({
    id: 9,
    status: "review",
    activity: [
      { at: at(0, 8), by: "owner", action: "created", note: "" },
      { at: at(0, 12), by: "owner", action: "reopened", note: "again", undone_at: at(0, 12, 1) },
      { at: at(0, 12, 1), by: "owner", action: "undone", note: "undone" },
    ],
  });
  const t = toTask(raw, dir, NOW);
  assert.equal(t.status, "review");
  assert.equal(t.events.at(-1)?.text, "You undid your last change");
});
