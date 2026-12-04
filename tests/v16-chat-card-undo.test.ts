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
