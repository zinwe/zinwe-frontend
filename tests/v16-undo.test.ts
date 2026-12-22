/**
 * v1.6 TASK-03 around the engine: the 409 words (undoRefusal), ApiError carrying a 409 body, the sample backend's undo
 * (my_undo, rev, the three refusals) and the button set before and after the undo window.
 * Run: npm test. The app's extensionless imports and `window` are stubbed by tests/support (test-only).
 */
import "./support/register.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
const win = Object.assign(new EventTarget(), { setTimeout, clearTimeout, localStorage: memory(), sessionStorage: memory(), location: { search: "", pathname: "/", href: "http://test/" } });
Object.assign(globalThis, { window: win, sessionStorage: win.sessionStorage, localStorage: win.localStorage });

const { ApiError } = await import("../src/lib/api/index.ts");
const { setToken } = await import("../src/lib/session.ts");
const { teamTaskAction } = await import("../src/lib/api/teamTasks.ts");
const { teamTasksSample } = await import("../src/dashboard/fixtures/teamTasks.ts");
const { buildDirectory, happen, toTask, undoRefusal } = await import("../src/dashboard/tasks2/engine.ts");
import type { TeamTaskJson } from "../src/lib/api/teamTasks.ts";

const conflict = (body: unknown, message = "server words") => new ApiError("conflict", 409, message, {}, null, body);

test("undoRefusal: undo_locked says Reopen, the other undo codes keep the server's detail and hand back the task", () => {
  const task = { id: 5, status: "approved" };
  assert.deepEqual(undoRefusal(conflict({ code: "undo_locked", detail: "x", task })), { code: "undo_locked", text: "Too late to undo. Use Reopen.", task });
  assert.equal(undoRefusal(conflict({ code: "undo_conflict", detail: "It has already changed.", task }))?.text, "It has already changed.");
  assert.equal(undoRefusal(conflict({ code: "undo_not_yours", detail: "That was not you.", task }))?.text, "That was not you.");
  assert.equal(undoRefusal(conflict({ code: "nothing_to_undo", detail: "There is nothing to undo." }))?.task, null, "no task in the body = null");
  assert.equal(undoRefusal(conflict({ code: "undo_conflict" }, "fallback words"))?.text, "fallback words", "no detail: the error's own message");
});

test("undoRefusal: null for a non-409, a 409 that is not an undo code, a bare body and anything that is not an error", () => {
  assert.equal(undoRefusal(new ApiError("server", 500, "x", {}, null, { code: "undo_locked" })), null);
  assert.equal(undoRefusal(conflict({ code: "email_taken", detail: "Used." })), null);
  assert.equal(undoRefusal(conflict(null)), null);
  assert.equal(undoRefusal(conflict("text")), null);
  assert.equal(undoRefusal(new Error("boom")), null);
  assert.equal(undoRefusal(null), null);
});

test("http: a 409 carries its parsed body on the ApiError; other errors carry none", async () => {
  setToken("t");
  const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const real = globalThis.fetch;
  try {
    globalThis.fetch = reply(409, { code: "undo_locked", detail: "Too late.", task: { id: 3 } }) as typeof fetch;
    const err = await teamTaskAction(3, { action: "undo", undo_of: 1 }).catch((e: unknown) => e);
    assert.ok(err instanceof ApiError);
    assert.equal(err.status, 409);
    assert.equal(err.message, "Too late.");
    assert.deepEqual(err.body, { code: "undo_locked", detail: "Too late.", task: { id: 3 } });
    assert.equal(undoRefusal(err)?.code, "undo_locked");

    globalThis.fetch = reply(500, { detail: "oops" }) as typeof fetch;
    const other = await teamTaskAction(3, { action: "cancel" }).catch((e: unknown) => e);
    assert.ok(other instanceof ApiError);
    assert.equal(other.body, null);
  } finally {
    globalThis.fetch = real;
  }
});

const refused = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => undoRefusal(e));
const inReview = async () => (await teamTasksSample.list()).find((t) => t.status === "review")!;

test("sample backend: approve opens my_undo and bumps rev; undo restores review and the log marks it undone", async () => {
  const t0 = await inReview();
  assert.ok(t0, "the sample data has a task in review");
  const done = await teamTasksSample.act(t0.id, { action: "approve" });
  assert.equal(done.status, "approved");
  assert.equal(done.my_undo?.action, "approved", "the server's activity names, not the request's");
  assert.equal(done.my_undo && done.my_undo.seconds_left > 290 && done.my_undo.seconds_left <= 300, true);
  assert.equal((done.rev ?? 0) > (t0.rev ?? 0), true);
  const back = await teamTasksSample.act(t0.id, { action: "undo", undo_of: done.my_undo!.activity_id });
  assert.equal(back.status, "review");
  assert.equal(back.my_undo, null);
  assert.equal(back.activity.find((a) => a.id === done.my_undo!.activity_id)?.undone_at != null, true);
  assert.equal((back.rev ?? 0) > (done.rev ?? 0), true);
});

test("sample backend: a second undo, a wrong activity and a changed task are refused with 409 and the task", async () => {
  const t0 = await inReview();
  const done = await teamTasksSample.act(t0.id, { action: "approve" });
  const wrong = await refused(teamTasksSample.act(t0.id, { action: "undo", undo_of: done.my_undo!.activity_id + 999 }));
  assert.equal(wrong?.code, "nothing_to_undo");
  assert.equal(wrong?.task?.id, t0.id);
  await teamTasksSample.act(t0.id, { action: "undo", undo_of: done.my_undo!.activity_id });
  assert.equal((await refused(teamTasksSample.act(t0.id, { action: "undo" })))?.code, "nothing_to_undo");

  const again = await teamTasksSample.act(t0.id, { action: "cancel" });
  assert.equal(again.my_undo?.action, "cancelled");
  await teamTasksSample.act(t0.id, { action: "restore" });
  const changed = await refused(teamTasksSample.act(t0.id, { action: "undo", undo_of: again.my_undo!.activity_id }));
  assert.equal(changed?.code, "undo_conflict", "the task moved on since: undo would clobber it");
});

test("sample backend: after the window the answer is undo_locked", async () => {
  const t0 = await inReview();
  const done = await teamTasksSample.act(t0.id, { action: "approve" });
  const realNow = Date.now;
  Date.now = () => realNow() + 301_000;
  try {
    assert.equal((await refused(teamTasksSample.act(t0.id, { action: "undo", undo_of: done.my_undo!.activity_id })))?.code, "undo_locked");
  } finally {
    Date.now = realNow;
  }
});

const NOW = Date.now();
const dir = buildDirectory([{ id: 4, name: "Priya Nair", role: "designer", is_active: true, device: null }] as never, [], [], "Ananya Rao");
const people = [{ member_id: 4, name: "Priya Nair", state: "done" as const, steps_total: 0, steps_done: 0, seen_at: null, done_at: null }];
const base = (o: Partial<TeamTaskJson>): TeamTaskJson =>
  ({ id: 1, title: "T", note: "", due_at: new Date(NOW + 3_600_000).toISOString(), priority: "normal", status: "review", mode: "all", in_order: false, people, activity: [], created_at: new Date(NOW - 3_600_000).toISOString(), updated_at: new Date(NOW).toISOString(), ...o }) as TeamTaskJson;

test("buttons: Reopen is offered on an approved task inside and after the undo window; Undo itself is a separate control", () => {
  const inside = toTask(base({ status: "approved", my_undo: { activity_id: 1, action: "approved", until: "", seconds_left: 120 } }), dir, NOW);
  const after = toTask(base({ status: "approved", my_undo: null }), dir, NOW);
  for (const t of [inside, after]) {
    const acts = happen(t, dir, NOW).btns.map((b) => b.act);
    assert.equal(acts.includes("reopen"), true, "Reopen stays in both cases");
    assert.equal(acts.includes("undo"), false, "Undo is never a button of the sentence: the card draws it from myUndo");
  }
  assert.ok(inside.myUndo, "inside the window the task carries the undo for the card's Undo m:ss control");
  assert.equal(after.myUndo, null, "after it the card has nothing to draw");
});
