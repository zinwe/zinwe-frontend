/**
 * v1.6 HOME-02: the Home Chats button's list and count (recentChats.ts has no runtime imports).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatGroup } from "../src/lib/api/chat.ts";
import type { Member } from "../src/lib/api/devices.ts";
import { RECENT_MAX, prefixOf, recentChats, unreadChatKeys } from "../src/dashboard/overview/recentChats.ts";

const member = (id: number, over: Partial<Member> & { at?: string } = {}): Member => {
  const { at, ...rest } = over;
  return { id, name: `M${id}`, is_active: true, unread: 0, last_message: at ? { text: `hi ${id}`, sender: "member", at } : null, ...rest } as unknown as Member;
};
const group = (id: number, over: Partial<ChatGroup> = {}): ChatGroup =>
  ({ id, kind: "group", name: `G${id}`, icon: "", unread: 0, last_message: null, last_message_at: null, member_ids: [], ...over }) as unknown as ChatGroup;

test("unread keys: people and groups with unread lines, plus marked chats, counted once", () => {
  const keys = unreadChatKeys([member(1, { unread: 3 }), member(2), member(3, { unread: 1, is_active: false })], [group(5, { unread: 2 })], ["p2", "g5"]);
  assert.deepEqual([...keys].sort(), ["g5", "p1", "p2"]);
});

test("recent: unread first, then the newest; a group and a person both appear", () => {
  const rows = recentChats(
    [member(1, { at: "2026-12-04T09:00:00Z" }), member(2, { at: "2026-12-04T11:00:00Z" }), member(3, { unread: 2, at: "2026-12-01T09:00:00Z" })],
    [group(9, { last_message_at: "2026-12-04T10:00:00Z", last_message: { text: "plan", by: null, at: "2026-12-04T10:00:00Z" } })],
    [],
  );
  assert.deepEqual(rows.map((r) => r.key), ["p3", "p2", "g9", "p1"]);
  assert.equal(rows[2].preview, "plan");
  assert.equal(rows[0].unread, 2);
});

test("recent: a chat marked as unread sorts with the unread ones", () => {
  const rows = recentChats([member(1, { at: "2026-12-04T09:00:00Z" }), member(2, { at: "2026-12-04T11:00:00Z" })], [], ["p1"]);
  assert.deepEqual(rows.map((r) => r.key), ["p1", "p2"]);
  assert.equal(rows[0].isUnread, true);
  assert.equal(rows[0].unread, 0);
});

test("recent: members who left are out, ties go by name, at most 6", () => {
  assert.deepEqual(recentChats([member(1, { is_active: false }), member(2)], [], []).map((r) => r.key), ["p2"]);
  assert.deepEqual(recentChats([member(2, { name: "Zed" }), member(1, { name: "Amy" })], [], []).map((r) => r.name), ["Amy", "Zed"]);
  const many = Array.from({ length: 12 }, (_, i) => member(i + 1));
  assert.equal(recentChats(many, [], []).length, RECENT_MAX);
});

test("recent: a file line previews as its name", () => {
  const m = member(1, { last_message: { text: "", sender: "member", at: "2026-12-04T09:00:00Z", file: { name: "plan.pdf" } } });
  assert.equal(recentChats([m], [], [])[0].preview, "📎 plan.pdf");
});

test("recent: six rows at most, as on the board", () => {
  assert.equal(RECENT_MAX, 6);
});

test("recent: 'You:' for the owner's line, a first name for a teammate in a group, none for a person's own reply", () => {
  assert.equal(prefixOf("person", { kind: "owner" }), "You:");
  assert.equal(prefixOf("person", { kind: "member" }), "");
  assert.equal(prefixOf("group", { kind: "member", name: "Vikram Singh" }), "Vikram:");
  assert.equal(prefixOf("group", { kind: "owner", name: "Ananya" }), "You:");
  assert.equal(prefixOf("group", { kind: "member", name: "V" }, true), "");
  assert.equal(prefixOf("group", null), "");
  const rows = recentChats(
    [member(1, { last_message: { text: "ok", sender: "owner", at: "2026-12-04T09:00:00Z" } })],
    [group(9, { last_message_at: "2026-12-04T10:00:00Z", last_message: { text: "merged", by: { kind: "member", member_id: 2, name: "Vikram Singh" }, at: "2026-12-04T10:00:00Z" } })],
    [],
  );
  assert.deepEqual(rows.map((r) => r.by), ["Vikram:", "You:"]);
});
