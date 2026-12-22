/**
 * v1.6 L26: the chat task card runs Approve / Reopen through the tasks2 engine, whose toast says "Approved · Undo".
 * undoToast is that seam: with `my_undo` it speaks the action's word with an Undo that calls the server; without it
 * (a backend before TASK-03) it says the plain line as before.
 */
import "./support/register.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
const win = Object.assign(new EventTarget(), { setTimeout, clearTimeout, location: { search: "", pathname: "/", href: "http://test/" } });
Object.assign(globalThis, { window: win });
const { undoToast } = await import("../src/dashboard/tasks2/actions.ts");

const team = (calls: unknown[]) => ({ act: { undo: async (t: unknown) => (calls.push(t), null) } }) as never;

test("undoToast: Approved with Undo, and Undo asks the server", async () => {
  const said: Array<{ text: string; undo?: () => void }> = [];
  const calls: unknown[] = [];
  const saved = { id: 7, myUndo: { activityId: 3 } } as never;
  undoToast(team(calls), saved, "Approved", "Approved.", (text, undo) => said.push({ text, undo }));
  assert.equal(said[0].text, "Approved");
  assert.equal(typeof said[0].undo, "function");
  said[0].undo?.();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(calls.length, 1);
  assert.equal(said[1].text, "Undone.");
});

test("undoToast: Reopened wording, and the plain line without my_undo", () => {
  const said: string[] = [];
  undoToast(team([]), { id: 1, myUndo: { activityId: 1 } } as never, "Reopened", "", (t) => said.push(t));
  undoToast(team([]), { id: 1, myUndo: null } as never, "Approved", "Approved.", (t, u) => said.push(u ? "undo" : t));
  assert.deepEqual(said, ["Reopened", "Approved."]);
});

const { settleTask } = await import("../src/dashboard/tasks2/actions.ts");

test("settleTask: Approve and Reopen go through team.act.action by id and say the word with Undo", async () => {
  const sent: Array<[number, unknown]> = [];
  const t = {
    act: {
      action: async (id: number, body: unknown) => (sent.push([id, body]), { id, myUndo: { activityId: 9 } }),
      undo: async () => null,
    },
  } as never;
  const said: Array<{ text: string; undo: boolean }> = [];
  const say = (text: string, undo?: () => void) => said.push({ text, undo: typeof undo === "function" });
  await settleTask(t, 12, "approve", "", say);
  await settleTask(t, 12, "reopen", "Check again", say);
  assert.deepEqual(sent, [
    [12, { action: "approve" }],
    [12, { action: "reopen", note: "Check again" }],
  ]);
  assert.deepEqual(said, [
    { text: "Approved", undo: true },
    { text: "Reopened", undo: true },
  ]);
});

test("settleTask: a backend without my_undo says the plain line; a refusal rejects so the card shows it", async () => {
  const said: string[] = [];
  const ok = { act: { action: async (id: number) => ({ id, myUndo: null }) } } as never;
  await settleTask(ok, 1, "approve", "", (t) => said.push(t));
  assert.deepEqual(said, ["Approved."]);
  const bad = { act: { action: async () => Promise.reject(new Error("nope")) } } as never;
  await assert.rejects(settleTask(bad, 1, "reopen", "x", () => {}), /nope/);
});

test("wiring: the chat card uses settleTask; the Chat page hands sayTask to the panel and has one toast", async () => {
  const { readFileSync } = await import("node:fs");
  const card = readFileSync(new URL("../src/dashboard/chat/TaskCard.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../src/dashboard/pages/TeamChatPage.tsx", import.meta.url), "utf8");
  assert.match(card, /settleTask\(viaTeam\.team, t\.id, "approve"/);
  assert.match(card, /settleTask\(viaTeam\.team, t\.id, "reopen"/);
  const panel = page.slice(page.indexOf("<TaskPanel"));
  assert.match(panel.slice(0, panel.indexOf("/>")), /say=\{sayTask\}/);
  assert.doesNotMatch(page, /<Toast /);
});
