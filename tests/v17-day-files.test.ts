/** TASK-05 (F4) Day board model and TASK-07 (F5) task files: lanes, ranks, drops, truncated words, file lines. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TeamTaskJson } from "../src/lib/api/teamTasks.ts";
import { buildTaskCreateBody } from "../src/lib/api/taskCreateBody.ts";
import type { TeamTaskCreate } from "../src/lib/api/teamTasks.ts";
import { afterIdFor, applyPlaced, computedLane, dayHint, layoutDay, MORE_LINE, undoClock, undoSecondsLeft, type PendingMove } from "../src/dashboard/tasks2/dayBoardModel.ts";
import { clipLabel, fileCount, fileLine, fileOpenable, filesHead, liveFileCount, roomForFiles, taskFilesOf, TASK_FILES_MAX } from "../src/dashboard/tasks2/taskFileModel.ts";

const mk = (id: number, lane: "today" | "next" | "done", rank: string | null = null, extra: Partial<TeamTaskJson> = {}): TeamTaskJson =>
  ({ id, title: `T${id}`, note: "", due_at: null, priority: "normal", status: "sent", steps: [], activity: [], created_at: "", updated_at: "", board: { lane, rank, placed: rank !== null }, ...extra }) as TeamTaskJson;
const ids = (l: TeamTaskJson[]) => l.map((t) => t.id);

test("layout: loose tiles keep the server order, placed tiles follow by rank (code-point order)", () => {
  const lanes = layoutDay([mk(1, "today"), mk(2, "today", "b"), mk(3, "today", "a"), mk(4, "today"), mk(5, "next"), mk(6, "done")]);
  assert.deepEqual(ids(lanes.today), [1, 4, 3, 2]);
  assert.deepEqual(ids(lanes.next), [5]);
  assert.deepEqual(ids(lanes.done), [6]);
});

test("layout: ranks compare as plain strings, never locale order (Z before a, 10 before 2)", () => {
  const lanes = layoutDay([mk(1, "next", "a"), mk(2, "next", "Z"), mk(3, "next", "2"), mk(4, "next", "10")]);
  assert.deepEqual(ids(lanes.next), [4, 3, 2, 1]);
});

test("layout: equal ranks fall back to the task id", () => {
  assert.deepEqual(ids(layoutDay([mk(9, "today", "m"), mk(3, "today", "m")]).today), [3, 9]);
});

test("layout: a move in flight shows after its neighbour; first means first among the placed", () => {
  const base = [mk(1, "today"), mk(2, "today", "a"), mk(3, "today", "b"), mk(7, "next")];
  const after: PendingMove = { id: 7, lane: "today", afterId: 2 };
  assert.deepEqual(ids(layoutDay(base, after).today), [1, 2, 7, 3]);
  assert.deepEqual(ids(layoutDay(base, after).next), []);
  // null, or a tile without a placement: after the loose tiles, ahead of the placed ones (tasks 6.3)
  assert.deepEqual(ids(layoutDay(base, { id: 7, lane: "today", afterId: null }).today), [1, 7, 2, 3]);
  assert.deepEqual(ids(layoutDay(base, { id: 7, lane: "today", afterId: 1 }).today), [1, 7, 2, 3]);
});

test("layout: dropping on Done puts the tile first in Done; a reorder inside a lane works", () => {
  const base = [mk(1, "today", "a"), mk(2, "today", "b"), mk(3, "today", "c"), mk(8, "done")];
  assert.deepEqual(ids(layoutDay(base, { id: 1, lane: "done", afterId: null }).done), [1, 8]);
  assert.deepEqual(ids(layoutDay(base, { id: 1, lane: "today", afterId: 3 }).today), [2, 3, 1]);
});

test("layout: 25 tiles in one lane all show (the board holds a full day)", () => {
  const many = Array.from({ length: 25 }, (_, i) => mk(i + 1, i % 2 ? "today" : "next"));
  const lanes = layoutDay(many);
  assert.equal(lanes.today.length + lanes.next.length, 25);
});

test("applyPlaced: the answer's board (and task, when an action ran) replace the tile", () => {
  const list = [mk(1, "today"), mk(2, "next")];
  const out = applyPlaced(list, 2, { lane: "today", rank: "k", placed: true });
  assert.deepEqual(out[1].board, { lane: "today", rank: "k", placed: true });
  assert.equal(out[0], list[0]);
  const done = applyPlaced(list, 1, { lane: "done", rank: null, placed: false }, mk(1, "done", null, { status: "approved" }));
  assert.equal(done[0].status, "approved");
  assert.equal(done[0].board?.lane, "done");
});

test("afterIdFor: upper half = before the tile, lower half = after it, off a tile = first", () => {
  const lane = [10, 11, 12];
  assert.equal(afterIdFor(lane, 99, 11, false), 11);
  assert.equal(afterIdFor(lane, 99, 11, true), 10);
  assert.equal(afterIdFor(lane, 99, 10, true), null);
  assert.equal(afterIdFor(lane, 99, null, false), null);
  // the dragged tile itself is skipped: dropping 11 on the upper half of 12 goes after 10
  assert.equal(afterIdFor(lane, 11, 12, true), 10);
});

test("undo: with no seconds_left it counts down from `until`, never below zero", () => {
  const t = { my_undo: { activity_id: 5, action: "approve", until: "2026-12-12T10:05:00Z", seconds_left: 252 } };
  const at = Date.parse("2026-12-12T10:00:28Z");
  assert.equal(undoSecondsLeft(t, at), 272);
  assert.equal(undoSecondsLeft(t, Date.parse("2026-12-12T10:06:00Z")), 0);
  assert.equal(undoSecondsLeft({ my_undo: null }, at), 0);
  assert.equal(undoClock(272), "4:32");
  assert.equal(undoClock(5), "0:05");
});

test("words: the hint counts tasks and says the due date never moves; the more line names both caps", () => {
  assert.match(dayHint(25), /^25 tasks on your day\./);
  assert.match(dayHint(1), /^1 task on your day\./);
  assert.match(dayHint(3), /Moving a tile never changes its due date\.$/);
  assert.match(MORE_LINE, /500 open/);
  assert.match(MORE_LINE, /100 done today/);
});

test("fallback lanes: due today or earlier and needs-you are Today, the rest open is Next, closed today is Done", () => {
  const now = new Date(2026, 11, 12, 15, 0).getTime();
  const base = { approvedAt: null, cancelledAt: null, updatedAt: now };
  assert.equal(computedLane({ ...base, status: "sent", dueAt: new Date(2026, 11, 12, 17, 0).getTime() }, now), "today");
  assert.equal(computedLane({ ...base, status: "sent", dueAt: new Date(2026, 11, 11, 17, 0).getTime() }, now), "today");
  assert.equal(computedLane({ ...base, status: "sent", dueAt: new Date(2026, 11, 13, 9, 0).getTime() }, now), "next");
  assert.equal(computedLane({ ...base, status: "sent", dueAt: null }, now), "next");
  assert.equal(computedLane({ ...base, status: "review", dueAt: new Date(2026, 11, 20).getTime() }, now), "today");
  assert.equal(computedLane({ ...base, status: "approved", dueAt: null, approvedAt: new Date(2026, 11, 12, 9, 0).getTime() }, now), "done");
  assert.equal(computedLane({ ...base, status: "approved", dueAt: null, approvedAt: new Date(2026, 11, 11, 9, 0).getTime() }, now), null);
});

// ---- files ----

const att = (o: Record<string, unknown>) => ({ id: "f1", name: "Lumen-brief.pdf", size: 2_516_582, kind: "document", state: "ok", available: true, added_by: "owner", by_member_id: null, ...o });

test("files: read from the task JSON, oldest first, a row that is not a file is skipped", () => {
  const files = taskFilesOf({ attachments: [att({}), att({ id: "f2", name: "hero.jpg", kind: "image", added_by: "member", by_member_id: 4 }), { name: "no id" } as never] });
  assert.equal(files.length, 2);
  assert.equal(files[0].addedBy, "owner");
  assert.equal(files[1].addedBy, "member");
  assert.equal(files[1].byMemberId, 4);
  assert.equal(files[1].kind, "image");
  assert.equal(fileCount({ attachments: [att({}), att({ id: "x" })] }), 2);
  assert.equal(fileCount({}), 0);
  assert.equal(fileCount(null), 0);
});

test("files: 'Opens while {name}'s PC is on' for a member's file, the browser line for the owner's", () => {
  const [mine, theirs] = taskFilesOf({ attachments: [att({}), att({ id: "f2", name: "hero.jpg", size: 1_887_437, added_by: "member", by_member_id: 4 })] });
  assert.equal(fileLine(mine, { first: "", off: false }), "2.4 MB · from you · Opens while Zinwe is open here");
  assert.equal(fileLine(theirs, { first: "Priya", off: false }), "1.8 MB · from Priya · Opens while Priya’s PC is on");
  assert.equal(fileLine(theirs, { first: "Priya", off: true }), "1.8 MB · from Priya · Priya’s PC is off. Opens when it is on again");
});

test("files: a stopped, gone or old file says so and Open is off", () => {
  const [stopped, old] = taskFilesOf({ attachments: [att({ state: "stopped", available: false }), att({ id: "o", state: "old", available: false })] });
  assert.match(fileLine(stopped, { first: "", off: false }), /Not shared any more\.$/);
  assert.match(fileLine(old, { first: "", off: false }), /Kept for 30 days/);
  assert.equal(fileOpenable(stopped), false);
  assert.equal(fileOpenable(taskFilesOf({ attachments: [att({})] })[0]), true);
});

test("files: 20 per task, only files still shared count", () => {
  const rows = Array.from({ length: 19 }, (_, i) => att({ id: `f${i}` }));
  const files = taskFilesOf({ attachments: [...rows, att({ id: "dead", state: "gone", available: false })] });
  assert.equal(files.length, 20);
  assert.equal(liveFileCount(files), 19);
  assert.equal(roomForFiles(files), 1);
  assert.equal(TASK_FILES_MAX, 20);
  assert.equal(roomForFiles(taskFilesOf({ attachments: Array.from({ length: 20 }, (_, i) => att({ id: `g${i}` })) })), 0);
});

test("files: headings and the paperclip label", () => {
  assert.equal(filesHead(2), "Files · 2");
  assert.equal(filesHead(0), "Files");
  assert.equal(clipLabel(1), "1 file");
  assert.equal(clipLabel(3), "3 files");
});

test("create body: attachment_ids go with the task (capped at 20), and are left out when empty", () => {
  const base: TeamTaskCreate = { title: "A", note: "", due_at: null, priority: "normal", member_ids: [9], group_id: null, post_in_group: false, mode: "all", in_order: false, repeat: "", steps: [] };
  assert.equal("attachment_ids" in buildTaskCreateBody(base), false);
  assert.equal("attachment_ids" in buildTaskCreateBody({ ...base, attachment_ids: [] }), false);
  assert.deepEqual(buildTaskCreateBody({ ...base, attachment_ids: ["a", "b"] }).attachment_ids, ["a", "b"]);
  assert.equal(buildTaskCreateBody({ ...base, attachment_ids: Array.from({ length: 25 }, (_, i) => `f${i}`) }).attachment_ids?.length, 20);
});
