/**
 * L86 lane web-mchat (2.12 dev journeys M-1, L-1, L-2, L-3 + the avatar nit): member web on the live channel, the
 * owner's "You:" from `last.by_kind`, the owner-file lines in another browser, the holder probe before a download.
 * Run: npm test (node --test; register.mjs reads `import.meta.env` as {} and resolves extensionless imports).
 */
import "./support/register.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
const { CHAT_COPY, LIST_TOPICS, TASK_TOPICS, newestFromOthers, readDue, threadMissingText, threadRoom, threadTopic, tokenTag } = await import("../src/member/liveRules.ts");
const { topicsOf, touches } = await import("../src/dashboard/live/topics.ts");
const { authorOf, normaliseGroup } = await import("../src/lib/api/chat.ts");
const { prefixOf, recentChats } = await import("../src/dashboard/overview/recentChats.ts");
const { OTHER_BROWSER, fileLine, fileWaitingText, taskFilesOf } = await import("../src/dashboard/tasks2/taskFileModel.ts");
const { dlView, waitingText } = await import("../src/lib/chatFileModel.ts");

const ME = 5;

// ---- M-1: which events reach the member's screens ----

test("thread topic and typing room: owner chat = a<my id>, a group or direct chat = g<id>, nothing open = null", () => {
  assert.equal(threadTopic("owner", null, ME), "chat:a5");
  assert.equal(threadRoom("owner", null, ME), "a5");
  assert.equal(threadTopic("3", 3, ME), "chat:g3");
  assert.equal(threadRoom("3", 3, ME), "g3");
  assert.equal(threadTopic(null, null, ME), null);
  assert.equal(threadRoom("9", null, ME), null, "a conversation id the list doesn't know yet");
});

test("member events: an owner line, an owner read mark and a group line reload the right thread and the list", () => {
  const owner = [threadTopic("owner", null, ME)!];
  const group = [threadTopic("3", 3, ME)!];
  // admin chat rows for subject m5 name the member (core §3.7)
  assert.ok(touches(owner, topicsOf("admin_chat.message.new", { member_id: ME, message: { id: 1 } })));
  assert.ok(touches(owner, topicsOf("admin_chat.read", { member_id: ME, side: "owner", state: "read", ids: [2] })), "Seen from the owner");
  assert.ok(touches(owner, topicsOf("admin_chat.message.deleted", { member_id: ME, message_id: 7 })));
  assert.ok(!touches(owner, topicsOf("chat.message.new", { conversation_id: 3 })));
  assert.ok(touches(group, topicsOf("chat.message.new", { conversation_id: 3, kind: "group", line: { id: 9 } })));
  assert.ok(touches(group, topicsOf("chat.read", { conversation_id: 3, reader: { kind: "member", member_id: 4 } })), "Seen by N");
  assert.ok(touches(group, topicsOf("chat.message.edited", { conversation_id: 3 })));
  assert.ok(!touches(group, topicsOf("chat.message.new", { conversation_id: 4 })), "another chat leaves this one alone");
  // the list (Chat list + Home "Unread chats") hears every chat event; tasks hear task events
  assert.ok(touches(LIST_TOPICS, topicsOf("admin_chat.message.new", { member_id: ME })));
  assert.ok(touches(LIST_TOPICS, topicsOf("chat.conversation.upsert", { conversation: { id: 8 } })));
  assert.ok(touches(TASK_TOPICS, topicsOf("task.upsert", { task_id: 11, rev: 2 })));
  assert.ok(!touches(TASK_TOPICS, topicsOf("chat.message.new", { conversation_id: 3 })));
});

test("read marks for a group / direct chat: first load marks only when unread; later every newer line once", () => {
  assert.deepEqual(readDue(undefined, 40, 0), { mark: 40, read: false }, "opened, nothing unread: no POST");
  assert.deepEqual(readDue(undefined, 40, 2), { mark: 40, read: true });
  assert.deepEqual(readDue(40, 41, 0), { mark: 41, read: true }, "a live line arrived before the list said unread");
  assert.deepEqual(readDue(41, 41, 1), { mark: 41, read: false }, "the same line again (poll) is not marked twice");
  assert.deepEqual(readDue(41, 39, 0), { mark: 41, read: false }, "a deleted newest line never moves the mark back");
  assert.equal(newestFromOthers([{ id: 50, mine: true }, { id: 44, mine: false }, { id: 47, mine: false }]), 47);
  assert.equal(newestFromOthers([{ id: 50, mine: true }]), 0);
});

test("404 words: the old-backend sentence only when the chat routes are missing; a single gone chat says so", () => {
  assert.equal(threadMissingText(true), "Chat isn't on the web yet. Use the Zinwe app on your PC.");
  assert.equal(threadMissingText(false), CHAT_COPY.gone);
  assert.notEqual(CHAT_COPY.gone, CHAT_COPY.notOnWeb);
});

test("token tag: stable for one token, different for another, and never the token itself", () => {
  const a = tokenTag("zm_aaaaaaaaaaaaaaaaaaaaaaaa");
  assert.equal(a, tokenTag("zm_aaaaaaaaaaaaaaaaaaaaaaaa"));
  assert.notEqual(a, tokenTag("zm_aaaaaaaaaaaaaaaaaaaaaaab"));
  assert.ok(!a.includes("zm_") && a.length < 10);
});

// ---- L-1: Home → Recent chats writes "You:" for the owner's own group line ----

test("L-1 last.by_kind: 'you' (be-mchat) or 'owner' makes the owner's own group line read 'You:'; without it, today's first name", () => {
  const withKind = normaliseGroup({ id: 9, name: "QA212 Group", unread: 0, last: { text: "group line from the owner", by: "QA", by_kind: "owner", at: "2026-12-23T06:10:00Z" }, last_message_at: "2026-12-23T06:10:00Z" });
  assert.equal(withKind.last_message?.by?.kind, "owner");
  assert.equal(recentChats([], [withKind], [])[0].by, "You:");
  const member = normaliseGroup({ id: 9, name: "G", unread: 0, last: { text: "hi", by: "Asha", by_kind: "member", at: "2026-12-23T06:10:00Z" } });
  assert.equal(recentChats([], [member], [])[0].by, "Asha:");
  const old = normaliseGroup({ id: 9, name: "G", unread: 0, last: { text: "hi", by: "QA", at: "2026-12-23T06:10:00Z" } });
  assert.equal(old.last_message?.by?.kind, "member", "an older backend: a plain name stays a member's (unchanged)");
  assert.equal(recentChats([], [old], [])[0].by, "QA:");
  assert.equal(authorOf("", "owner"), null, "a system line keeps no author");
  assert.deepEqual(authorOf({ kind: "member", member_id: 4, name: "Ravi" }, "owner"), { kind: "member", member_id: 4, name: "Ravi" }, "an object author is read as it is");
  assert.equal(prefixOf("group", authorOf("QA", "owner")), "You:");
  // be-mchat (z_chat/services.py _last_by_kind) sends "you" for the reader's own line: on owner routes, the owner's.
  const real = normaliseGroup({ id: 9, name: "QA212 Group", unread: 0, last: { text: "group line from the owner", by: "QA", by_kind: "you", at: "2026-12-23T06:10:00Z" } });
  assert.equal(real.last_message?.by?.kind, "owner");
  assert.equal(recentChats([], [real], [])[0].by, "You:");
  const system = normaliseGroup({ id: 9, name: "G", unread: 0, last: { text: "Asha joined", by: "", by_kind: "system", at: "2026-12-23T06:10:00Z" } });
  assert.equal(system.last_message?.by, null);
  assert.equal(recentChats([], [system], [])[0].by, "", "a system line has no prefix");
});

// ---- L-2 / L-3: the owner's task file in another browser ----

const ownerFile = taskFilesOf({ attachments: [{ id: "f1", name: "brief.txt", size: 21, mime: "text/plain", available: true, state: "ok", added_by: "owner", by_member_id: null }] } as never)[0];
const memberFile = taskFilesOf({ attachments: [{ id: "f2", name: "pic.png", size: 2048, mime: "image/png", available: true, state: "ok", added_by: "member", by_member_id: 13 }] } as never)[0];

test("L-3 the owner's file: 'here' in the browser that keeps it, 'your other browser' anywhere else", () => {
  assert.equal(fileLine(ownerFile, { first: "", off: false }), "21 B · from you · Opens while Zinwe is open here", "unchanged when not told");
  assert.equal(fileLine(ownerFile, { first: "", off: false, heldHere: true }), "21 B · from you · Opens while Zinwe is open here");
  assert.equal(fileLine(ownerFile, { first: "", off: false, heldHere: false }), `21 B · from you · ${OTHER_BROWSER.opens}`);
  assert.equal(fileLine(memberFile, { first: "Asha", off: false }), "2 KB · from Asha · Opens while Asha’s PC is on");
  assert.equal(fileWaitingText(ownerFile, { first: "", off: false, heldHere: false }), "Waiting for your other browser…");
  assert.equal(fileWaitingText(ownerFile, { first: "", off: false, heldHere: true }), undefined);
  assert.equal(fileWaitingText(memberFile, { first: "Asha", off: false, heldHere: false }), undefined, "a member's PC keeps its own words");
});

test("L-2 the waiting state names the holder: the override, else 'Waiting for Asha's PC…'", () => {
  assert.equal(dlView({ s: "waiting" }, "", OTHER_BROWSER.waiting).note, "Waiting for your other browser…");
  assert.equal(dlView({ s: "waiting" }, "Asha").note, waitingText("Asha"));
  assert.equal(dlView({ s: "waiting" }, "Asha").disabled, true);
  assert.equal(dlView({ s: "idle" }, "Asha", OTHER_BROWSER.waiting).note, null, "the override only changes the waiting line");
});

// ---- L-2: the holder probe (byte 0) before the browser gets the address ----

type FetchFn = typeof fetch;
async function withFetch<T>(fake: FetchFn, run: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = fake;
  try {
    return await run();
  } finally {
    globalThis.fetch = real;
  }
}

test("L-2 probeRelay: asks for byte 0 only; 206 = the holder is there; 503 = away; busy and 410 keep their words", async () => {
  const { probeRelay, SenderOffline } = await import("../src/lib/api/chatFiles.ts");
  const asked: Array<string | null> = [];
  await withFetch(
    (async (_u: string, init?: RequestInit) => {
      asked.push(new Headers(init?.headers).get("Range"));
      return new Response(new Uint8Array([81]), { status: 206, headers: { "Content-Range": "bytes 0-0/21", "Content-Length": "1" } });
    }) as FetchFn,
    () => probeRelay("https://relay.example/get/f1?t=x", 21),
  );
  assert.deepEqual(asked, ["bytes=0-0"]);

  await assert.rejects(
    withFetch((async () => new Response(JSON.stringify({ detail: "Asha's PC is off." }), { status: 503 })) as FetchFn, () => probeRelay("https://relay.example/get/f1", 3)),
    (e: unknown) => e instanceof SenderOffline,
  );
  await assert.rejects(
    withFetch((async () => new Response(JSON.stringify({ detail: "The relay is busy. Try again in a minute." }), { status: 503 })) as FetchFn, () => probeRelay("https://relay.example/get/f1", 3)),
    (e: unknown) => e instanceof Error && !(e instanceof SenderOffline) && /busy/.test(e.message),
  );
  await assert.rejects(
    withFetch((async () => new Response(JSON.stringify({ detail: "This file isn't shared any more." }), { status: 410 })) as FetchFn, () => probeRelay("https://relay.example/get/f1", 3)),
    (e: unknown) => (e as { status?: number }).status === 410,
  );
  // An empty file has no byte 0 (the relay would answer 416): nothing is asked.
  let calls = 0;
  await withFetch((async () => (calls++, new Response(null, { status: 416 }))) as FetchFn, () => probeRelay("https://relay.example/get/f0", 0));
  assert.equal(calls, 0);
});

// ---- M-1: the hub signs in with the member's token, and one tab holds one channel ----

test("hub: startLive(memberLiveAuth) asks for the ticket with 'Member <token>'; an owner start after it closes it cleanly", async () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const g = globalThis as Record<string, unknown>;
  const had = { window: g.window, document: g.document, fetch: g.fetch };
  const timers = new Set<ReturnType<typeof setTimeout>>();
  g.window = {
    localStorage: storage,
    sessionStorage: storage,
    location: { protocol: "https:", host: "dev.frontend.zinwe.io" },
    addEventListener() {},
    removeEventListener() {},
    setTimeout: (fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      timers.add(t);
      return t;
    },
    clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
    setInterval: () => 0,
    clearInterval: () => undefined,
  };
  g.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  const auths: Array<string | null> = [];
  g.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).includes("/api/live/")) auths.push(new Headers(init?.headers).get("Authorization"));
    return new Response(JSON.stringify({ enabled: false, reason: "server_off", recheck_s: 900 }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as FetchFn;
  try {
    store.set("zinwe.member.token", "zm_member_token_1");
    const { setToken, clearToken } = await import("../src/lib/session.ts");
    setToken("owner_token_1"); // session.ts caches the token it read at import, so set it through its own call
    const { startLive } = await import("../src/dashboard/live/hub.ts");
    const { memberLiveAuth } = await import("../src/member/memberLive.ts");
    const releaseMember = startLive(memberLiveAuth("zm_member_token_1"));
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(auths.length > 0, "a ticket / config call was made");
    assert.ok(auths.every((a) => a === "Member zm_member_token_1"), JSON.stringify(auths));
    // The owner's dashboard in the same tab takes over: the member channel stops, its late release does nothing.
    auths.length = 0;
    const releaseOwner = startLive();
    releaseMember();
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(auths.length > 0 && auths.every((a) => a === "Token owner_token_1"), JSON.stringify(auths));
    releaseOwner();
    releaseOwner(); // twice is harmless
    clearToken();
  } finally {
    for (const t of timers) clearTimeout(t);
    g.window = had.window;
    g.document = had.document;
    g.fetch = had.fetch;
  }
});

// ---- nit: a member role this build does not know never breaks the owner's Home ----

test("avatars: an unknown member role reads as 'other' (no crash); known roles keep their colours", async () => {
  const { ROLE_COLORS, roleColors } = await import("../src/dashboard/team/roleColors.ts");
  const [line, tint, ink] = roleColors("QA" as never);
  assert.deepEqual([line, tint, ink], [...ROLE_COLORS.other]);
  assert.deepEqual(roleColors("sales"), ROLE_COLORS.sales);
  assert.deepEqual(roleColors(""), ROLE_COLORS.other);
  assert.deepEqual(roleColors(undefined), ROLE_COLORS.other);
});
