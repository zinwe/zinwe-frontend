/** TASK-04 (F3): the one add-task sheet's call body, source card text, due pick and deep-link-safe prefill helpers. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTaskCreateBody, dueParts, isMissingRoute, newClientId } from "../src/lib/api/taskCreateBody.ts";
import type { TeamTaskCreate } from "../src/lib/api/teamTasks.ts";
import { madeFrom } from "../src/dashboard/chat/makeTask.ts";
import { dueDay, dueIso } from "../src/dashboard/tasks2/engine.ts";

const NOW = new Date(2026, 11, 10, 15, 0, 0).getTime(); // Thu 10 Dec 2026, 3 PM
const base: TeamTaskCreate = {
  title: "  Send the GST invoice  ",
  note: "Use the new template.",
  due_at: null,
  priority: "high",
  member_ids: [9],
  group_id: null,
  post_in_group: false,
  mode: "all",
  in_order: false,
  repeat: "",
  steps: [],
};

test("body: who / due / checklist / created_via as tasks 6.5 names them", () => {
  const b = buildTaskCreateBody({ ...base, due: dueDay(1, "6:00 PM", NOW), steps: [{ title: " Draft ", owner_id: 9 }, { title: "", owner_id: null }, { title: "Send", owner_id: null }] });
  assert.equal(b.title, "Send the GST invoice");
  assert.deepEqual(b.who, { member_ids: [9], group_id: null, me: false });
  assert.deepEqual(b.due, { date: "2026-12-11", time: "18:00" });
  assert.deepEqual(b.checklist, [{ title: "Draft", owner_id: 9 }, { title: "Send" }]);
  assert.equal(b.created_via, "dashboard");
  assert.equal(b.priority, "high");
  assert.equal("mode" in b, false, "one person: no mode");
  assert.equal("source" in b, false);
  assert.equal("client_id" in b, false);
});

test("body: a team or a group sends mode; a group goes by id with post_in_group", () => {
  assert.equal(buildTaskCreateBody({ ...base, member_ids: [4, 9], mode: "any" }).mode, "any");
  const g = buildTaskCreateBody({ ...base, member_ids: [4, 9], group_id: 3, post_in_group: true });
  assert.equal(g.who.group_id, 3);
  assert.equal(g.post_in_group, true);
});

test("body: Make task sends source and client_id; a missing url or id is left out", () => {
  const b = buildTaskCreateBody({ ...base, source: { kind: "chat_line", id: 5531 }, client_id: "abc-12345678" });
  assert.deepEqual(b.source, { kind: "chat_line", id: 5531 });
  assert.equal(b.client_id, "abc-12345678");
  assert.deepEqual(buildTaskCreateBody({ ...base, source: { kind: "page", url: "https://x.example/p" } }).source, { kind: "page", url: "https://x.example/p" });
});

test("due: any time = null time; from due_at the local day and clock", () => {
  assert.deepEqual(dueDay(0, "Any time", NOW), { date: "2026-12-10", time: null });
  assert.deepEqual(dueDay(2, "9:00 AM", NOW), { date: "2026-12-12", time: "09:00" });
  assert.deepEqual(dueParts(dueIso(0, "Any time", NOW)), { date: "2026-12-10", time: null });
  assert.deepEqual(dueParts(dueIso(3, "12:00 PM", NOW)), { date: "2026-12-13", time: "12:00" });
  assert.equal(dueParts(null), null);
  assert.equal(dueParts("not a date"), null);
  assert.deepEqual(buildTaskCreateBody({ ...base, due_at: dueIso(1, "3:00 PM", NOW) }).due, { date: "2026-12-11", time: "15:00" });
  assert.equal(buildTaskCreateBody({ ...base, due: null, due_at: dueIso(1, "3:00 PM", NOW) }).due, null, "an explicit null due wins");
});

test("client id: 8-64 of [A-Za-z0-9_-], new each time", () => {
  const a = newClientId();
  assert.match(a, /^[A-Za-z0-9_-]{8,64}$/);
  assert.notEqual(a, newClientId());
});

test("a 404 means an older backend (use the v1.4 call); other errors are real", () => {
  assert.equal(isMissingRoute({ status: 404 }), true);
  assert.equal(isMissingRoute({ status: 400 }), false);
  assert.equal(isMissingRoute(new Error("x")), false);
  assert.equal(isMissingRoute(null), false);
});

test("madeFrom: head and text for the sheet's source card", () => {
  const m = madeFrom({ kind: "chat_line", id: 5531, by: "Emily", where: "Design", at: new Date(2026, 11, 10, 11, 2).toISOString(), text: "Hero options are in Figma,\n three versions." });
  assert.equal(m.head, "From Emily’s message in Design · 11:02 AM");
  assert.equal(m.text, "Hero options are in Figma, three versions.");
  assert.equal(m.kind, "chat_line");
  assert.equal(madeFrom({ kind: "admin_line", id: 1, by: null, where: "Chat", at: new Date(2026, 11, 10, 0, 5).toISOString(), text: "x" }).head, "From your message in Chat · 12:05 AM");
  assert.equal(madeFrom({ kind: "admin_line", id: 1, by: null, where: "Chat", at: "bad", text: "x" }).head, "From your message in Chat");
});

import { parseTaskHash } from "../src/dashboard/tasks2/engine.ts";
test("deep links: #new=1&m= and #task= keep working", () => {
  assert.deepEqual(parseTaskHash("#new=1&m=priya"), { create: true, m: "priya", task: null });
  assert.deepEqual(parseTaskHash("new=1&m=12"), { create: true, m: "12", task: null });
  assert.deepEqual(parseTaskHash("#task=812"), { create: false, m: null, task: 812 });
  assert.deepEqual(parseTaskHash("#task=0"), { create: false, m: null, task: null });
  assert.deepEqual(parseTaskHash(""), { create: false, m: null, task: null });
});

test("patch body: PATCH /api/tasks/<id>/ names due and checklist, keeps step ids, caps at 50, sends only what changed", async () => {
  const { buildTaskPatchBody } = await import("../src/lib/api/taskCreateBody.ts");
  const long = "x".repeat(200);
  const b = buildTaskPatchBody({
    title: ` ${long} `,
    due_at: new Date(2026, 11, 11, 18, 0).toISOString(),
    steps: [{ id: 7, title: " Draft ", owner_id: 9 }, { title: "", owner_id: null }, { title: "Send", owner_id: null }],
  });
  assert.equal((b.title as string).length, 200, "a 121-200 char title is sent whole");
  assert.deepEqual(b.due, { date: "2026-12-11", time: "18:00" });
  assert.deepEqual(b.checklist, [{ id: 7, title: "Draft", owner_id: 9 }, { title: "Send" }]);
  assert.deepEqual(Object.keys(buildTaskPatchBody({ priority: "high" })), ["priority"]);
  assert.equal((buildTaskPatchBody({ steps: Array.from({ length: 60 }, (_, i) => ({ title: `s${i}`, owner_id: null })) }).checklist as unknown[]).length, 50, "more than 20 items");
  assert.equal(buildTaskPatchBody({ due_at: null }).due, null, "no due clears it");
});
