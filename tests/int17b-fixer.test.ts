/**
 * INT-17W (milestone 2.12, lane web-int17b fixer): the review findings on the v1.6 + v1.7 web merge.
 *  #8  a one-task-API task with no activity in hand still asks the server to undo (no `undo_of`), as v1.7 did.
 *  #4  the phone "New task" button is a pill (no leftover 56 px circle rule); the dead .tv-padd2 rules are gone (#12).
 *  #5/#11  the docked group window's task cards get the same 3 s "Approved · Undo" toast (D1, L2), inside the window.
 *  #6  the Chat page QuickAdd's "Sent to …" toast keeps its Undo, like the Tasks page.
 * Run: npm test. The app's extensionless imports and `window` are stubbed by tests/support (test-only).
 */
import "./support/register.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
const win = Object.assign(new EventTarget(), { setTimeout, clearTimeout, localStorage: memory(), sessionStorage: memory(), location: { search: "", pathname: "/", href: "http://test/" } });
Object.assign(globalThis, { window: win, sessionStorage: win.sessionStorage, localStorage: win.localStorage });

const { setToken } = await import("../src/lib/session.ts");
const { undoTaskAction } = await import("../src/lib/api/tasksV2.ts");
const { buildDirectory, toTask, undoTarget } = await import("../src/dashboard/tasks2/engine.ts");
import type { TeamTaskJson } from "../src/lib/api/teamTasks.ts";

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const NOW = Date.parse("2026-12-22T10:00:00Z");
const dir = buildDirectory([{ id: 4, name: "Priya Nair", role: "designer", is_active: true, device: null }] as never, [], [], "Ananya Rao");
const raw = (o: Partial<TeamTaskJson> = {}): TeamTaskJson =>
  ({
    id: 7, title: "Send the quote", note: "", due_at: null, priority: "normal", status: "approved", mode: "all", in_order: false,
    created_at: "2026-12-22T09:00:00Z", updated_at: "2026-12-22T09:59:00Z", people: [{ member_id: 4, state: "finished" }], steps: [], activity: [], ...o,
  }) as TeamTaskJson;

// ---- #8: undo without an activity in hand ----

test("undoTarget: a one-task-API task with no my_undo still goes to /api/tasks/ with no activity (server takes the latest)", () => {
  assert.deepEqual(undoTarget(toTask(raw({ kind: "assigned", my_undo: null }), dir, NOW)), { activityId: null, route: "tasks" });
  assert.deepEqual(undoTarget(toTask(raw({ kind: "assigned" }), dir, NOW)), { activityId: null, route: "tasks" });
  // The v1.4 route needs undo_of, and sample data never reaches the server: nothing to undo there.
  assert.equal(undoTarget(toTask(raw({ my_undo: null }), dir, NOW)), null);
  assert.equal(undoTarget(toTask(raw({ kind: "assigned" }), dir, NOW), true), null);
  // With an activity the rule is unchanged.
  const withUndo = raw({ kind: "assigned", my_undo: { activity_id: 31, action: "approved", until: "2026-12-22T10:05:00Z", seconds_left: 300 } });
  assert.deepEqual(undoTarget(toTask(withUndo, dir, NOW)), { activityId: 31, route: "tasks" });
});

test("undoTaskAction: no activity = {action: 'undo'} with no undo_of; with one = undo_of; both on /api/tasks/<id>/action/", async () => {
  setToken("t");
  const real = globalThis.fetch;
  const seen: { url: string; method: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(raw({ kind: "assigned", status: "review" })), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const t = toTask(raw({ kind: "assigned", my_undo: null }), dir, NOW);
    const to = undoTarget(t);
    assert.ok(to && to.route === "tasks");
    await undoTaskAction(t.id, to.activityId);
    await undoTaskAction(t.id, 31);
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(seen.length, 2);
  assert.ok(seen.every((s) => s.method === "POST" && new URL(s.url, "http://x").pathname === "/api/tasks/7/action/"), JSON.stringify(seen));
  assert.deepEqual(seen[0].body, { action: "undo" });
  assert.deepEqual(seen[1].body, { action: "undo", undo_of: 31 });
});

test("wiring: act.undo returns 'nothing to undo' only when undoTarget is null and hands the (maybe null) activity on", () => {
  const hook = src("src/dashboard/tasks2/useTeamTasks.ts");
  assert.match(hook, /if \(!to\) return "There is nothing to undo\.";/);
  assert.match(hook, /to\.route === "tasks" \? await undoTaskAction\(t\.id, to\.activityId\)/);
});

// ---- #4 / #12: the phone New task pill, dead rules ----

test("tasks2.css: one .tv-fab look (hidden on desktop, a pill on the phone with width/height auto); no 56 px circle, no .tv-padd2", () => {
  const css = src("src/dashboard/tasks2/tasks2.css");
  const fabRules = css.match(/\.tv-fab\{[^}]*\}/g) ?? [];
  assert.ok(fabRules.length >= 2, fabRules.join("\n"));
  assert.ok(fabRules.every((r) => !/width:56px|height:56px|border-radius:28px/.test(r)), "no leftover circle rule");
  const phone = fabRules.find((r) => r.includes("position:fixed"));
  assert.ok(phone && /width:auto/.test(phone) && /height:auto/.test(phone) && /white-space:nowrap/.test(phone), phone);
  assert.ok(!css.includes("tv-padd2"), "the replaced header button's rules are gone");
});

// ---- #5 / #11: the docked group window's task-card toast ----

test("useToast: an inline variant draws the same toast in place (tv-toast--in), with a style that is not fixed", () => {
  const toast = src("src/dashboard/tasks2/toast.tsx");
  assert.match(toast, /export function useToast\(\{ inline = false \}: \{ inline\?: boolean \} = \{\}\)/);
  assert.match(toast, /inline \? "tv tv-toast tv-toast--in" : "tv tv-toast"/);
  const css = src("src/dashboard/tasks2/tasks2.css");
  assert.match(css, /\.tv-toast\.tv-toast--in\{position:static;/);
});

test("wiring: the docked group window's TaskCard says through tasks2 useToast (inline), not the plain note line", () => {
  const g = src("src/dashboard/float/GroupWindowBody.tsx");
  assert.match(g, /const \{ say: sayTask, node: taskToast \} = useToast\(\{ inline: true \}\);/);
  assert.match(g, /<TaskCard [^\n]*say=\{sayTask\} \/>/);
  assert.ok(!g.includes("say={setNote}"), "the card no longer drops Undo and opts");
  assert.equal((g.match(/\{taskToast\}/g) ?? []).length, 1);
});

// ---- #6: the Chat page QuickAdd keeps its Undo ----

test("wiring: the Chat page QuickAdd gets the page's task toast say (with Undo), not the text-only say", () => {
  const page = src("src/dashboard/pages/TeamChatPage.tsx");
  const qa = page.slice(page.indexOf("<QuickAdd"), page.indexOf("/>", page.indexOf("onCancel={() => setQuick(false)}", page.indexOf("<QuickAdd"))));
  assert.match(qa, /say=\{sayTask\}/);
  assert.ok(!/say=\{say\}/.test(qa), qa);
});
