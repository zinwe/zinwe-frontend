/** F4/F5 fixer: the task API client's pure parts (walk, fallback, day board answer, undo clock, by-id tasks), a stubbed request. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptFetched, listWithFallback, loadDay, parseDayBoard, refreshFetched, stampUndo, walkAssigned, type PageJson } from "../src/lib/api/tasksV2Model.ts";
import { BOARD_DONE_CAP, BOARD_OPEN_CAP, dayHint, endAfterId, undoSecondsLeft } from "../src/dashboard/tasks2/dayBoardModel.ts";
import { fileCount, fileLine, taskFilesOf } from "../src/dashboard/tasks2/taskFileModel.ts";
import type { TeamTaskJson } from "../src/lib/api/teamTasks.ts";

const mk = (id: number, extra: Partial<TeamTaskJson> = {}): TeamTaskJson => ({ id, title: `T${id}`, note: "", status: "sent", ...extra }) as TeamTaskJson;
const missing = () => Object.assign(new Error("no route"), { status: 404 });

test("walk: follows next_cursor page by page and sends the scope, status, order and limit", async () => {
  const seen: Record<string, string>[] = [];
  const pages: Record<string, PageJson> = { "": { results: [mk(1), mk(2)], next_cursor: "c1" }, c1: { results: [mk(3)], next_cursor: null } };
  const out = await walkAssigned(async (q) => {
    seen.push(q);
    return pages[q.cursor ?? ""];
  });
  assert.deepEqual(out.map((t) => t.id), [1, 2, 3]);
  assert.deepEqual(seen[0], { scope: "assigned", status: "all", order: "updated", limit: "300" });
  assert.equal(seen[1].cursor, "c1");
});

test("walk: a 200 without results is not the task API (404), a repeated cursor ends the walk, the page cap holds", async () => {
  await assert.rejects(walkAssigned(async () => ({}) as PageJson), (e: { status?: number }) => e.status === 404);
  let calls = 0;
  const loop = await walkAssigned(async () => {
    calls += 1;
    return { results: [mk(calls)], next_cursor: "same" };
  });
  assert.equal(loop.length, 2); // first page, then the same cursor once, then stop
  let n = 0;
  const capped = await walkAssigned(async () => ({ results: [mk(++n)], next_cursor: `c${n}` }), Date.now, 5);
  assert.equal(capped.length, 5);
});

test("walk: a real list past 6000 tasks is read whole (the old 20-page cap is gone)", async () => {
  let page = 0;
  const out = await walkAssigned(async () => {
    page += 1;
    return { results: Array.from({ length: 300 }, (_, i) => mk(page * 1000 + i)), next_cursor: page < 25 ? `p${page}` : null };
  });
  assert.equal(out.length, 25 * 300);
});

test("fallback: only a 404 goes to the v1.4 list; any other error is thrown", async () => {
  const legacy = [mk(9)];
  assert.deepEqual(await listWithFallback(() => Promise.reject(missing()), async () => legacy), legacy);
  assert.deepEqual(await listWithFallback(async () => [mk(1)], async () => legacy), [mk(1)]);
  await assert.rejects(listWithFallback(() => Promise.reject(Object.assign(new Error("boom"), { status: 500 })), async () => legacy), /boom/);
});

test("day board: parses tasks and truncated, null on 404 / no results / tasks without board, rethrows other errors", async () => {
  const board = { lane: "today", rank: null, placed: false } as const;
  const ok = await loadDay(async (q) => {
    assert.deepEqual(q, { view: "day", scope: "assigned" });
    return { results: [mk(1, { board })], truncated: true, server_time: "2026-12-12T10:00:00Z" };
  });
  assert.equal(ok?.truncated, true);
  assert.equal(ok?.serverTime, "2026-12-12T10:00:00Z");
  assert.equal(ok?.tasks.length, 1);
  assert.equal((await loadDay(async () => ({ results: [mk(1, { board })] })))?.truncated, false);
  assert.equal(await loadDay(() => Promise.reject(missing())), null);
  assert.equal(await loadDay(async () => ({}) as PageJson), null);
  assert.equal(parseDayBoard({ results: [mk(1), mk(2)] }, 0), null);
  assert.deepEqual(parseDayBoard({ results: [] }, 0)?.tasks, []);
  await assert.rejects(loadDay(() => Promise.reject(Object.assign(new Error("down"), { status: 500 }))), /down/);
});

test("undo clock: a REST answer counts down from seconds_left, so a wrong PC clock changes nothing", () => {
  const arrived = 1_000_000;
  const t = stampUndo(mk(1, { my_undo: { activity_id: 1, action: "approve", until: "2026-12-12T10:05:00Z", seconds_left: 252 } }), arrived);
  assert.equal(undoSecondsLeft(t, arrived), 252);
  assert.equal(undoSecondsLeft(t, arrived + 12_000), 240);
  assert.equal(undoSecondsLeft(t, arrived + 253_000), 0);
  // `until` is years away on this PC's clock; the countdown still comes from seconds_left.
  assert.equal(undoSecondsLeft(t, arrived + 1_000), 251);
  assert.equal(stampUndo(mk(2), 5).my_undo, undefined);
});

test("undo clock: without seconds_left it falls back to `until`", () => {
  const t = mk(1, { my_undo: { activity_id: 1, action: "approve", until: "2026-12-12T10:05:00Z", seen_at: 1 } });
  assert.equal(undoSecondsLeft(t, Date.parse("2026-12-12T10:04:00Z")), 60);
});

test("by-id tasks: a personal task is never accepted; the others are", () => {
  assert.equal(acceptFetched(mk(1, { kind: "personal" })), null);
  assert.equal(acceptFetched(null), null);
  assert.equal(acceptFetched(mk(2, { kind: "assigned" }))?.id, 2);
  assert.equal(acceptFetched(mk(3))?.id, 3);
});

test("by-id tasks: refresh drops what the list holds, what was deleted or turned personal, and keeps a failed ask", async () => {
  const held = new Map<number, TeamTaskJson>([1, 2, 3, 4, 5].map((i) => [i, mk(i)]));
  await refreshFetched(held, [mk(1)], async (id) => {
    if (id === 2) throw missing();
    if (id === 3) return mk(3, { kind: "personal" });
    if (id === 4) throw Object.assign(new Error("net"), { kind: "network" });
    return mk(5, { title: "Renamed" });
  });
  assert.deepEqual([...held.keys()].sort(), [4, 5]);
  assert.equal(held.get(5)?.title, "Renamed");
  assert.equal(held.get(4)?.title, "T4");
  await refreshFetched(held, [], async () => { throw Object.assign(new Error("gone"), { kind: "forbidden" }); });
  assert.deepEqual([...held.keys()], []);
});

test("drops: an empty-area drop and a menu move land at the end of the lane (after the last placed tile)", () => {
  const lane = [mk(1, { board: { lane: "today", rank: null, placed: false } }), mk(2, { board: { lane: "today", rank: "a", placed: true } }), mk(3, { board: { lane: "today", rank: "b", placed: true } })];
  assert.equal(endAfterId("today", lane, 9), 3);
  assert.equal(endAfterId("today", lane, 3), 2);
  assert.equal(endAfterId("today", [lane[0]], 9), null);
  assert.equal(endAfterId("done", lane, 9), null);
});

test("words: the phone hint names the Move button instead of dragging; the caps are the contract's 500 and 100", () => {
  assert.match(dayHint(4, true), /^4 tasks on your day\. Use a tile’s Move button to plan it\./);
  assert.doesNotMatch(dayHint(4, true), /Drag/);
  assert.match(dayHint(4), /Drag a tile to plan it/);
  assert.equal(BOARD_OPEN_CAP, 500);
  assert.equal(BOARD_DONE_CAP, 100);
});

test("files: no 'their’s' when the adder is unknown; the clip counts the files still shared", () => {
  const att = (o: Record<string, unknown>) => ({ id: "f", name: "a.pdf", size: 1000, kind: "document", state: "ok", available: true, added_by: "member", by_member_id: 4, ...o });
  const [f] = taskFilesOf({ attachments: [att({})] });
  assert.equal(fileLine(f, { first: "", off: false }).includes("their’s"), false);
  assert.match(fileLine(f, { first: "", off: false }), /Opens while the sender’s PC is on$/);
  assert.match(fileLine(f, { first: "", off: true }), /The sender’s PC is off\. Opens when it is on again$/);
  assert.equal(fileCount({ attachments: [att({}), att({ id: "g", state: "stopped" }), att({ id: "h", state: "gone" })] }), 1);
});
