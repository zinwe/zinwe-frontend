/**
 * INT-17W (milestone 2.12, lane web-int17b): v1.6 (version-v2-dev, P1-P6 + L26) merged into the v1.7 web (L63).
 * The pieces where the two met: one Undo for every screen (route + activity), the undo clock when a copy has no
 * `seconds_left`, the toast rule (D1/L2 server undo 3 s "word · Undo" everywhere, other Undo toasts keep 5 s per L77),
 * ApiError's 409 body living in errors.ts, and the docked windows on the live channel.
 * Run: npm test.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ApiError } from "../src/lib/api/errors.ts";
import type { TeamTaskJson } from "../src/lib/api/teamTasks.ts";
import { buildDirectory, toTask, undoLeftMs, undoOf, undoRefusal, undoTarget } from "../src/dashboard/tasks2/engine.ts";
import { DAY_UNDO_MS, TOAST_MS, TOAST_UNDO_MS, toastPlan } from "../src/dashboard/tasks2/sheetModel.ts";

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const NOW = Date.parse("2026-12-22T10:00:00Z");
const dir = buildDirectory([{ id: 4, name: "Priya Nair", role: "designer", is_active: true, device: null }] as never, [], [], "Ananya Rao");

function raw(o: Partial<TeamTaskJson> = {}): TeamTaskJson {
  return {
    id: 7,
    title: "Send the quote",
    note: "",
    due_at: null,
    priority: "normal",
    status: "approved",
    mode: "all",
    in_order: false,
    created_at: "2026-12-22T09:00:00Z",
    updated_at: "2026-12-22T09:59:00Z",
    people: [{ member_id: 4, state: "finished" }],
    steps: [],
    activity: [],
    ...o,
  } as TeamTaskJson;
}

// ---- One Undo for every screen ----

test("undoTarget: a task from the one task API (it has `kind`) is undone on /api/tasks/, any other on the v1.4 route", () => {
  const v17 = toTask(raw({ kind: "assigned", my_undo: { activity_id: 31, action: "approved", until: "2026-12-22T10:05:00Z", seconds_left: 300 } }), dir, NOW);
  assert.deepEqual(undoTarget(v17), { activityId: 31, route: "tasks" });
  const v16 = toTask(raw({ my_undo: { activity_id: 32, action: "approved", until: "2026-12-22T10:05:00Z", seconds_left: 300 } }), dir, NOW);
  assert.deepEqual(undoTarget(v16), { activityId: 32, route: "legacy" });
  // Sample data never calls the real task API.
  assert.equal(undoTarget(v17, true)?.route, "legacy");
});

test("undoTarget: the raw answer wins over an older myUndo (Day board hands the place answer); none = null", () => {
  const before = toTask(raw({ kind: "assigned", my_undo: { activity_id: 1, action: "reopened", until: "2026-12-22T10:05:00Z", seconds_left: 300 } }), dir, NOW);
  const fresh = raw({ kind: "assigned", my_undo: { activity_id: 2, action: "approved", until: "2026-12-22T10:05:00Z", seconds_left: 300 } });
  assert.equal(undoTarget({ ...before, raw: fresh })?.activityId, 2);
  assert.equal(undoTarget(toTask(raw(), dir, NOW)), null);
  assert.equal(undoTarget(toTask(raw({ my_undo: null }), dir, NOW)), null);
});

test("undoOf: seconds_left (server clock) counts; without it `until` against the PC clock (a live copy); spent = null", () => {
  const a = undoOf(raw({ my_undo: { activity_id: 3, action: "approved", until: "2030-01-01T00:00:00Z", seconds_left: 120 } }));
  assert.ok(a);
  assert.ok(Math.abs(undoLeftMs({ myUndo: a }) - 120_000) < 1000, "seconds_left wins over a far-off until");
  const b = undoOf(raw({ my_undo: { activity_id: 3, action: "approved", until: "2026-12-22T10:04:00Z" } }), NOW);
  assert.ok(b);
  const left = b.deadline - performance.now();
  assert.ok(left > 238_000 && left <= 240_000, `until counts from the PC clock: ${left}`);
  assert.equal(undoOf(raw({ my_undo: { activity_id: 3, action: "approved", until: "2026-12-22T09:59:00Z" } }), NOW), null);
  assert.equal(undoOf(raw({ my_undo: { activity_id: 3, action: "approved", until: "x", seconds_left: 0 } }), NOW), null);
  assert.equal(undoOf(raw({ my_undo: { activity_id: 3, action: "approved", until: "not a date" } }), NOW), null);
  assert.equal(undoOf(raw()), null);
});

test("wiring: TeamTaskActions has ONE undo(t) for every screen; the Day board uses it and shows the refusal words", () => {
  const hook = src("src/dashboard/tasks2/useTeamTasks.ts");
  assert.equal((hook.match(/^\s+undo\(/gm) ?? []).length, 1, "one undo in the actions interface");
  assert.equal((hook.match(/^\s+undo: async/gm) ?? []).length, 1, "one undo implementation");
  assert.match(hook, /undoTarget\(t, sampleNow\(\)\)/);
  assert.match(hook, /to\.route === "tasks" \? await undoTaskAction\(/);
  const day = src("src/dashboard/tasks2/DayBoard.tsx");
  assert.match(day, /const failed = await team\.act\.undo\(t\);/);
  assert.match(day, /say\(failed \?\? "Undone\. It is back on your board\."\)/);
});

// ---- Toasts: D1/L2 server undo 3 s everywhere, L77 (2) for the rest ----

test("toastPlan: a v1.6 server undo (undoAction) gets the 3 s 'word ·' form like the Day board; QuickAdd is 3 s too (L83 (1))", () => {
  assert.deepEqual(toastPlan("Approved", true, { undoAction: true }), { ms: DAY_UNDO_MS, text: "Approved ·" });
  assert.deepEqual(toastPlan("Reopened", true, { undoAction: true }), { ms: 3000, text: "Reopened ·" });
  assert.deepEqual(toastPlan("Cancelled", true, { day: true }), { ms: 3000, text: "Cancelled ·" });
  assert.deepEqual(toastPlan("Sent to Ravi.", true), { ms: TOAST_UNDO_MS, text: "Sent to Ravi." });
  assert.deepEqual(toastPlan("Undone.", false, { undoAction: true }), { ms: TOAST_MS, text: "Undone." });
});

test("wiring: undoToast asks for the undoAction form; the toast draws no second dot (toastPlan puts ' ·')", () => {
  const actions = src("src/dashboard/tasks2/actions.ts");
  assert.match(actions, /\{ undoAction: true \}/);
  assert.ok(!actions.includes("day: true"), "actions.ts never asks for the Day board form");
  const toast = src("src/dashboard/tasks2/toast.tsx");
  assert.ok(!toast.includes("tv-toast__dot"), "no separate dot element");
  assert.ok(!src("src/dashboard/tasks2/tasks2.css").includes("tv-toast__dot"), "no dead dot style");
});

// ---- ApiError keeps the 409 body (v1.6) in its node-testable home (v1.7) ----

test("ApiError (errors.ts) carries the 409 body, so undoRefusal reads the code and the task", () => {
  const e = new ApiError("conflict", 409, "Too late.", {}, null, { code: "undo_locked", task: { id: 7 } });
  assert.deepEqual(e.body, { code: "undo_locked", task: { id: 7 } });
  assert.equal(new ApiError("server", 500, "x").body, null);
  assert.equal(undoRefusal(e)?.text, "Too late to undo. Use Reopen.");
  const http = src("src/lib/api/http.ts");
  assert.equal((http.match(/class ApiError/g) ?? []).length, 0, "one ApiError class (errors.ts), re-exported by http.ts");
});

// ---- The v1.6 dock on the v1.7 live channel ----

test("wiring: a docked person window refreshes on live events only while active (shown, expanded, not behind Chat)", () => {
  const win = src("src/dashboard/float/ChatWindow.tsx");
  assert.match(win, /useLiveRefresh\(refreshThread, 20_000, \[adminTopic\(person\.id\)\], active\)/);
  assert.ok(!/setInterval/.test(win), "no second poll beside the live refresh");
  assert.match(win, /<ReconnectingBar \/>/);
  assert.match(win, /<TypingLine room=\{adminRoom\(person\.id\)\} \/>/);
});

test("wiring: a docked group window re-reads on its group's live topic while active, with typing and reconnecting", () => {
  const g = src("src/dashboard/float/GroupWindowBody.tsx");
  assert.match(g, /useLiveRefresh\(bump, 0, \[groupTopic\(group\.id\)\], active\)/);
  assert.match(g, /<TypingLine room=\{groupRoom\(group\.id\)\} \/>/);
  assert.match(g, /<ReconnectingBar \/>/);
});

test("wiring: the Chat page keeps v1.7 'make a task from a message' (madeFrom) AND v1.6 one toast + card Undo", () => {
  const page = src("src/dashboard/pages/TeamChatPage.tsx");
  assert.match(page, /team=\{team\}\s+say=\{sayTask\}\s+onMakeTask=\{\(m\) => makeTaskFrom\(m\.body \|\| m\.title \|\| "", null, \{ id: m\.id/);
  assert.ok(!page.includes("tasks/TaskForm"), "the retired v1.6-era TaskForm stays retired (F3)");
  assert.ok(!page.includes("<Toast "), "one toast for the page (v1.6 L26 followup)");
  assert.equal((page.match(/\{taskToast\}/g) ?? []).length, 1);
});

test("wiring: Tasks page keeps v1.6 D2 lane order + phone floating New task AND the v1.7 Day board", () => {
  const page = src("src/dashboard/pages/TasksPage.tsx");
  assert.match(page, /laneCompare\(L\.key\)\(a, b\)/);
  assert.match(page, /className="tv-fab"/);
  assert.match(page, /className="tv-head-stick"/);
  assert.match(page, /<DayBoard/);
  assert.match(page, /parseTaskHash/);
});
