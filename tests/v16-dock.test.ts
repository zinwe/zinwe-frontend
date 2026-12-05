/**
 * v1.6 HOME-03: the docked chat windows as data (people and groups, 3 / 2 / 1 by width, a 4th drops the oldest).
 * Run: npm test (node --test; dockModel.ts has no runtime imports).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatGroup } from "../src/lib/api/chat.ts";
import type { ChatBubbleRequest } from "../src/dashboard/features/chatBubble.ts";
import { closeWin, createDockStore, keyOf, kept, openWin, setWinMin, shown, visibleCount, type DockTarget, type DockWin } from "../src/dashboard/float/dockModel.ts";

const person = (id: number): DockTarget => ({ kind: "person", request: { person: { id, name: `P${id}` } } as unknown as ChatBubbleRequest });
const group = (id: number): DockTarget => ({ kind: "group", group: { id, name: `G${id}` } as unknown as ChatGroup });
const keys = (w: readonly DockWin[]) => w.map((x) => x.key);

test("keys: a person and a group with the same id are different windows", () => {
  assert.equal(keyOf(person(7)), "p7");
  assert.equal(keyOf(group(7)), "g7");
  assert.deepEqual(keys(openWin(openWin([], person(7)), group(7))), ["p7", "g7"]);
});

test("open: the 4th window drops the oldest", () => {
  let w: readonly DockWin[] = [];
  for (const t of [person(1), group(2), person(3), person(4)]) w = openWin(w, t);
  assert.deepEqual(keys(w), ["g2", "p3", "p4"]);
});

test("open: picking an open chat again brings it back, expanded and newest", () => {
  let w: readonly DockWin[] = [];
  for (const t of [person(1), group(2), person(3)]) w = openWin(w, t);
  w = setWinMin(w, "p1", true);
  w = openWin(w, group(2));
  assert.deepEqual(keys(w), ["p1", "p3", "g2"]);
  const t = person(1);
  w = openWin(w, t);
  assert.equal(w.find((x) => x.key === "p1")?.min, false);
  assert.equal(openWin(w, t), w, "same request again changes nothing");
});

test("visibleCount: 3 from 1180, 2 from 761 to 1179, 1 up to 760", () => {
  assert.deepEqual([1440, 1180, 1179, 761, 760, 390].map(visibleCount), [3, 3, 2, 2, 1, 1]);
});

test("shown / kept: the newest N show, the rest are kept in order", () => {
  let w: readonly DockWin[] = [];
  for (const t of [person(1), group(2), person(3)]) w = openWin(w, t);
  assert.deepEqual(keys(shown(w, 1440)), ["p1", "g2", "p3"]);
  assert.deepEqual(keys(shown(w, 1100)), ["g2", "p3"]);
  assert.deepEqual(keys(kept(w, 1100)), ["p1"]);
  assert.deepEqual(keys(shown(w, 390)), ["p3"]);
  assert.deepEqual(keys(kept(w, 390)), ["p1", "g2"]);
  assert.deepEqual(keys(kept(w, 1440)), []);
});

test("minimise keeps the order; closing the last leaves none", () => {
  let w: readonly DockWin[] = [];
  for (const t of [person(1), group(2)]) w = openWin(w, t);
  w = setWinMin(w, "p1", true);
  assert.deepEqual(keys(w), ["p1", "g2"]);
  assert.equal(w[0].min, true);
  w = closeWin(closeWin(w, "p1"), "g2");
  assert.equal(w.length, 0);
});

test("store: clear empties the dock and tells subscribers (sign-out must not leave the last account's chats)", () => {
  const store = createDockStore();
  let calls = 0;
  const off = store.subscribe(() => calls++);
  store.open(person(1));
  store.open(group(2));
  assert.deepEqual(keys(store.get()), ["p1", "g2"]);
  store.clear();
  assert.deepEqual(store.get(), []);
  assert.equal(calls, 3);
  store.clear();
  assert.equal(calls, 3, "clearing an empty dock is silent");
  off();
  store.open(person(3));
  assert.equal(calls, 3, "unsubscribed");
});

test("store: close reports what is left; front brings a window back expanded and newest", () => {
  const store = createDockStore();
  store.open(person(1));
  store.open(person(2));
  store.setMin("p1", true);
  store.front("p1");
  assert.deepEqual(keys(store.get()), ["p2", "p1"]);
  assert.equal(store.get()[1]?.min, false);
  assert.equal(store.close("p2"), 1);
});
