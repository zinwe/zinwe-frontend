/**
 * v1.8 web-drive-a (spec v18 §7 U1, U2, U3a, U3b, U9, ST1; core C47–C50; L76, L82): the return from Google (pending
 * out of the address bar before analytics), the connect error cards, the upload rules editor, the Storage list's
 * query / pills / allowed actions / bulk toast, the Drive + Storage API calls, the Picker answer, and the privacy text.
 * Run: npm test. Google is never called: fetch is stubbed per test.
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

const M = await import("../src/lib/driveModel.ts");
const api = await import("../src/lib/api/drive.ts");
const { ApiError, errorCode, errorDetail } = await import("../src/lib/api/index.ts");
const { setToken } = await import("../src/lib/session.ts");
const { cleanUrl } = await import("../src/lib/analytics.ts");
const { activeFor, NAV_TITLE } = await import("../src/dashboard/shell/shellContext.ts");
const { pickedIds, pickAnswer, leftOutText, isGoogleFormat, PICKER_MAX, PICKER_SCOPE } = await import("../src/dashboard/storage/googlePicker.ts");
const store = await import("../src/dashboard/storage/driveStore.ts");
import type { StorageRow } from "../src/lib/driveModel.ts";

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

// ---- U1: the return from Google ----

test("readDriveReturn: pending leaves the address, drive=finish stays; only on /app/storage", () => {
  const r = M.readDriveReturn("https://zinwe.io/app/storage?drive=finish&pending=Ab12_cd-34EF#x");
  assert.equal(r.finish, true);
  assert.equal(r.pending, "Ab12_cd-34EF");
  assert.equal(r.error, null);
  assert.equal(r.cleanHref, "https://zinwe.io/app/storage?drive=finish#x");
  // A silly pending is still taken out of the bar, but never kept.
  const bad = M.readDriveReturn("https://zinwe.io/app/storage?drive=finish&pending=%3Cscript%3E");
  assert.equal(bad.pending, null);
  assert.equal(bad.cleanHref, "https://zinwe.io/app/storage?drive=finish");
  assert.deepEqual(M.readDriveReturn("https://zinwe.io/app/team?pending=Ab12cd34ef"), { finish: false, pending: null, error: null, cleanHref: null });
  assert.equal(M.readDriveReturn("not a url").cleanHref, null);
});

test("readDriveReturn: drive_error words are sanitised to the callback's own list", () => {
  for (const code of ["denied", "expired", "scope_missing", "no_refresh", "google_error", "off"]) {
    assert.equal(M.readDriveReturn(`https://zinwe.io/app/storage?drive_error=${code}`).error, code);
  }
  assert.equal(M.readDriveReturn("https://zinwe.io/app/storage?drive_error=%3Cb%3Ehi").error, "google_error");
  assert.equal(M.readDriveReturn("https://zinwe.io/app/storage?drive_error=denied").cleanHref, null, "nothing private to strip");
});

test("stripDriveReturn: runs before React, keeps pending in this tab for 10 minutes, replaces the address", () => {
  const store = memory();
  const calls: Array<[unknown, string, string | undefined]> = [];
  const w = {
    location: { href: "https://zinwe.io/app/storage?drive=finish&pending=Pend1ng_ID_123" },
    history: { state: { k: 1 }, replaceState: (d: unknown, u: string, url?: string) => void calls.push([d, u, url]) },
    sessionStorage: store,
  };
  assert.equal(M.stripDriveReturn(w), true);
  assert.deepEqual(calls, [[{ k: 1 }, "", "https://zinwe.io/app/storage?drive=finish"]]);
  assert.equal(M.takePending(store), "Pend1ng_ID_123");
  const t0 = JSON.parse(store.getItem(M.PENDING_KEY)!).at as number;
  assert.equal(M.takePending(store, t0 + M.PENDING_TTL_MS - 1), "Pend1ng_ID_123");
  assert.equal(M.takePending(store, t0 + M.PENDING_TTL_MS + 1), null, "past 10 minutes");
  assert.equal(store.getItem(M.PENDING_KEY), null, "an expired one is wiped");
  M.savePending(store, "Pend1ng_ID_123", Date.now() + 10 * 60_000);
  assert.equal(M.takePending(store), null, "a time from the future is not trusted");
  M.savePending(store, "Pend1ng_ID_123");
  M.clearPending(store);
  assert.equal(M.takePending(store), null);
  // Nothing to do on other pages.
  assert.equal(M.stripDriveReturn({ ...w, location: { href: "https://zinwe.io/app" } }), false);
  assert.equal(M.takePending(null), null);
});

test("main.tsx strips the return before React starts; analytics never measures pending", () => {
  const main = src("main.tsx");
  assert.ok(main.indexOf("stripDriveReturn(window)") > 0 && main.indexOf("stripDriveReturn(window)") < main.indexOf("createRoot("));
  assert.equal(cleanUrl("https://zinwe.io/app/storage?drive=finish&pending=abc12345"), "https://zinwe.io/app/storage");
});

test("connectErrorCard: the board's cards for every callback word and finish refusal", () => {
  assert.equal(M.connectErrorCard("denied").title, "Google Drive wasn’t connected");
  const tick = M.connectErrorCard("scope_missing");
  assert.equal(tick.tick, true);
  assert.equal(tick.tone, "red");
  assert.equal(M.connectErrorCard("expired").retry, "Start again");
  assert.equal(M.connectErrorCard("pending_expired").key, "expired");
  assert.equal(M.connectErrorCard("drive_off").key, "off");
  assert.equal(M.connectErrorCard("off").retry, "", "no retry while Drive is switched off");
  assert.equal(M.connectErrorCard("not_your_pending").retry, "Start again");
  assert.equal(M.connectErrorCard("no_refresh").key, "google_error");
  assert.equal(M.connectErrorCard(undefined).key, "google_error");
});

// ---- U2: upload rules ----

test("rules editor: server rules ⇄ rows, the board's sentences, size checks", () => {
  const rows = M.rowsFromRules([
    { kinds: ["video"], over_mb: 100, then: "pc" },
    { kinds: [], over_mb: 500, then: "ask" },
    { kinds: ["image", "document"], over_mb: null, then: "drive" },
  ]);
  assert.deepEqual(rows.map((r) => r.kind), ["video", "any", "several"]);
  assert.equal(M.ruleSentence(rows[0]), "Videos over 100 MB stay on the PC.");
  assert.equal(M.ruleSentence(rows[1]), "For any file over 500 MB, Zinwe asks the sender each time.");
  assert.equal(M.ruleSentence({ ...rows[1], then: "pc" }), "Any file over 500 MB stays on the PC.");
  assert.equal(M.ruleSentence({ ...rows[1], then: "drive" }), "Any file over 500 MB goes to Google Drive.");
  assert.equal(M.ruleSentence(rows[2]), "Photos, Documents go to Google Drive.");
  assert.deepEqual(M.rulesFromRows(rows), [
    { kinds: ["video"], over_mb: 100, then: "pc" },
    { kinds: [], over_mb: 500, then: "ask" },
    { kinds: ["image", "document"], over_mb: null, then: "drive" },
  ]);
  assert.equal(M.mbProblem(""), "");
  assert.equal(M.mbProblem("1.5"), "A whole number of MB.");
  assert.equal(M.mbProblem("0"), "From 1 to 100,000 MB.");
  assert.equal(M.mbProblem("100001"), "From 1 to 100,000 MB.");
  assert.equal(M.rulesFromRows([{ ...rows[0], mb: "abc" }]), null);
  const eleven = Array.from({ length: 11 }, (_, i) => ({ ...rows[0], key: i }));
  assert.equal(M.rulesFromRows(eleven), null, "at most 10 rules");
  assert.equal(M.MAX_RULES, 10);
  assert.deepEqual(M.newRuleRow(rows), { key: 4, kind: "any", kinds: [], mb: "500", then: "ask" });
});

test("rules editor: dirty check and 400 field errors per row", () => {
  const saved = { mode: "drive" as const, version: 3, rules: [{ kinds: ["video" as const], over_mb: 100, then: "pc" as const }] };
  const rows = M.rowsFromRules(saved.rules);
  assert.equal(M.sameRules(saved, "drive", rows), true);
  assert.equal(M.sameRules(saved, "ask", rows), false);
  assert.equal(M.sameRules(saved, "drive", [{ ...rows[0], mb: "200" }]), false);
  assert.deepEqual(M.ruleErrors({ "rules[1].then": ["Pick one."], mode: ["Bad mode."] }), { form: ["Bad mode."], rows: { 1: "Pick one." } });
});

test("parseRules / parseDriveStatus: defensive defaults, Google links only, Picker needs all three keys", () => {
  const s = M.parseDriveStatus({
    enabled: true,
    state: "connected",
    google_email: "a@b.in",
    folder: { name: "Zinwe", url: "https://evil.example/x" },
    rules: { mode: "nope", rules: [{ kinds: ["video", "zip"], over_mb: "1", then: "drive" }] },
    picker: { enabled: true, client_id: "c", api_key: "", app_id: "1" },
  });
  assert.equal(s.folder, null, "only a drive.google.com folder link is shown");
  assert.equal(s.rules.mode, "drive");
  assert.deepEqual(s.rules.rules, [{ kinds: ["video"], over_mb: null, then: "drive" }]);
  assert.equal(s.picker.enabled, false, "no API key = no Picker");
  assert.equal(M.parseDriveStatus({ state: "weird" }).state, "never");
  assert.equal(M.parseDriveStatus({ picker: { enabled: true, client_id: "c", api_key: "k", app_id: "1" } }).picker.enabled, true);
});

// ---- U3a/U3b: the Storage list ----

const row = (over: { file?: Record<string, unknown>; [k: string]: unknown } = {}): StorageRow =>
  M.parseStorageRow({
    file: { id: "f1", name: "invoice.pdf", size: 81_000, kind: "document", store: "drive", drive: { state: "ready" }, opens: "anywhere", state: "ok", ...(over.file ?? {}) },
    sender: { kind: "member", member_id: 4, name: "Karan Malhotra" },
    place: { kind: "group", id: 2, name: "Design" },
    also_in: [{ kind: "task", id: 9, title: "Send the GST invoice" }],
    also_in_more: 0,
    move: null,
    ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== "file")),
  });
const connected = { state: "connected" as const, email: "a@b.in", otherEmail: null };

test("storageQuery: filters → the C50 query (chat g/a, task id, last N days, custom dates, cursor)", () => {
  const today = new Date(2026, 11, 23);
  assert.deepEqual(M.storageQuery(M.EMPTY_FILTERS, today), { limit: "50" });
  assert.deepEqual(M.storageQuery({ ...M.EMPTY_FILTERS, q: "  lumen ", person: "m4", place: "g2", kind: "video", store: "pc", state: "stopped", when: "7" }, today, "CUR", 20), {
    q: "lumen",
    person: "m4",
    chat: "g2",
    kind: "video",
    store: "pc",
    state: "stopped",
    from: "2026-12-17",
    to: "2026-12-23",
    cursor: "CUR",
    limit: "20",
  });
  assert.equal(M.storageQuery({ ...M.EMPTY_FILTERS, place: "a7" }, today).chat, "a7");
  assert.equal(M.storageQuery({ ...M.EMPTY_FILTERS, place: "t31" }, today).task, "31");
  assert.equal(M.storageQuery({ ...M.EMPTY_FILTERS, person: "x; drop" }, today).person, undefined);
  assert.deepEqual(M.storageQuery({ ...M.EMPTY_FILTERS, when: "custom", from: "2026-11-01", to: "bad" }, today), { from: "2026-11-01", limit: "50" });
  assert.equal(M.storageQuery({ ...M.EMPTY_FILTERS, when: "30" }, today).from, "2026-11-24");
  assert.equal(M.isFiltered(M.EMPTY_FILTERS), false);
  assert.equal(M.isFiltered({ ...M.EMPTY_FILTERS, when: "7" }), true);
});

test("whereKept: the board's pill for each state", () => {
  assert.deepEqual(M.whereKept(row(), connected, "Ananya"), { tone: "ok", pill: "On Drive", sub: "Opens anywhere" });
  assert.equal(M.whereKept(row(), { state: "broken", email: null, otherEmail: null }, "A").pill, "Drive isn’t connected");
  assert.equal(M.whereKept(row({ file: { state: "stopped", stopped_by: "owner" } }), connected, "Ananya").pill, "Stopped by Ananya");
  assert.equal(M.whereKept(row({ file: { state: "stopped", stopped_by: "sender" } }), connected, "Ananya").pill, "Stopped by Karan");
  assert.equal(M.whereKept(row({ file: { state: "old" } }), connected, "A").pill, "Not shared any more");
  assert.equal(M.whereKept(row({ file: { state: "gone", drive: { state: "missing" } } }), connected, "A").sub, "Not in Google Drive any more");
  const pc = { store: "pc", drive: null, opens: "holder_online" };
  assert.deepEqual(M.whereKept(row({ file: pc }), connected, "A"), { tone: "", pill: "On Karan’s PC", sub: "Opens while that PC is on" });
  assert.deepEqual(M.whereKept(row({ file: pc, move: { state: "requested", holder: "KARAN-PC", needs_update: false } }), connected, "A"), {
    tone: "work",
    pill: "Waiting to move",
    sub: "Starts when KARAN-PC is on",
  });
  assert.equal(M.whereKept(row({ file: pc, move: { state: "uploading", holder: "KARAN-PC", needs_update: false } }), connected, "A").pill, "Moving to Drive");
  assert.equal(M.whereKept(row({ file: pc, move: { state: "failed", holder: "KARAN-PC", needs_update: false } }), connected, "A").tone, "red");
  assert.equal(M.whereKept(row({ file: pc, move: { state: "requested", holder: "KARAN-PC", needs_update: true } }), connected, "A").pill, "Needs an update");
});

test("canMoveRow / onConnectedDrive / canTrashRow: what each row may do (C50)", () => {
  const pc = row({ file: { store: "pc", drive: null, opens: "holder_online" } });
  assert.equal(M.canMoveRow(pc, connected), true);
  assert.equal(M.canMoveRow(pc, { ...connected, state: "broken" }), false, "never without a connected Drive");
  assert.equal(M.canMoveRow(row(), connected), false, "already on Drive");
  assert.equal(M.canMoveRow(row({ file: { store: "pc", drive: null, opens: "holder_online", state: "stopped" } }), connected), false);
  assert.equal(M.canMoveRow(row({ file: { store: "pc", drive: null, opens: "holder_online" }, move: { state: "requested", holder: "", needs_update: false } }), connected), false);
  assert.equal(M.canMoveRow(row({ file: { store: "pc", drive: null, opens: "holder_online" }, move: { state: "failed", holder: "", needs_update: false } }), connected), true, "try again");

  const none = new Set<string>();
  const noRefusal = new Map<string, string>();
  assert.equal(M.canTrashRow(row(), connected, none, noRefusal), true);
  assert.equal(M.canTrashRow(row({ file: { imported: true } }), connected, none, noRefusal), false, "a backend imported flag hides it");
  assert.equal(M.canTrashRow(row(), connected, new Set(["f1"]), noRefusal), false, "imported in this session");
  assert.equal(M.canTrashRow(row(), connected, none, new Map([["f1", "not ours"]])), false, "after a 409 not_ours / drive_file_shared");
  assert.equal(M.canTrashRow(pc, connected, none, noRefusal), false, "only Drive files");
  assert.deepEqual([...M.TRASH_REFUSALS], ["not_ours", "drive_file_shared"]);
});

test("bulkMoveText: the queued count only, skipped by reason (L82)", () => {
  assert.equal(M.bulkMoveText({ requested: 3, skipped: [] }), "3 files are moving to Drive.");
  assert.equal(M.bulkMoveText({ requested: 1, skipped: [] }), "1 file is moving to Drive.");
  assert.equal(
    M.bulkMoveText({ requested: 2, skipped: [{ id: "a", code: "already_on_drive" }, { id: "b", code: "already_on_drive" }, { id: "c", code: "not_movable" }, { id: "d", code: "not_found" }] }),
    "2 files are moving to Drive. Skipped: 2 already on Drive, 1 can’t be moved, 1 not found.",
  );
  assert.equal(M.bulkMoveText({ requested: 0, skipped: [{ id: "a", code: "not_movable" }] }), "No new files are moving to Drive. Skipped: 1 can’t be moved.");
});

test("row words: also in, place, sizes, quota, when, count line, initials", () => {
  assert.equal(M.alsoInText(row()), "Also on the task “Send the GST invoice”");
  assert.equal(M.alsoInText(row({ also_in: [{ kind: "group", id: 1, name: "Office" }], also_in_more: 2 })), "Also in Office and 2 more");
  assert.equal(M.alsoInText(row({ also_in: [] })), "");
  assert.deepEqual(M.placeText({ kind: "admin", member_id: 3, name: "Fatima Sheikh" }), { name: "You and Fatima", kind: "Your chat" });
  assert.deepEqual(M.placeText({ kind: "task", id: 3, title: "Fix links" }), { name: "Fix links", kind: "Task" });
  assert.equal(M.sizeText(81_000), "79 KB", "KB whole, as the board");
  assert.equal(M.sizeText(2.4 * 1024 * 1024), "2.4 MB");
  assert.equal(M.sizeText(184 * 1024 * 1024), "184 MB");
  assert.deepEqual(M.quotaText({ limit: 15 * 1024 ** 3, usage: 11.2 * 1024 ** 3 }), { pct: 75, text: "11.2 GB of 15 GB used" });
  assert.deepEqual(M.quotaText({ limit: null, usage: 1024 ** 3 }), { pct: null, text: "1 GB used" });
  const now = new Date(2026, 11, 23, 15, 0);
  assert.equal(M.whenText(new Date(2026, 11, 23, 11, 2).toISOString(), now), "Today, 11:02 AM");
  assert.equal(M.whenText(new Date(2026, 11, 22, 18, 15).toISOString(), now), "Yesterday, 6:15 PM");
  assert.equal(M.whenText(new Date(2026, 11, 19, 9, 0).toISOString(), now), "Sat 19 Dec");
  assert.equal(M.whenText(new Date(2026, 9, 2).toISOString(), now), "2 Oct");
  assert.equal(M.whenText(new Date(2025, 9, 2).toISOString(), now), "2 Oct 2025");
  assert.equal(M.whenText(null, now), "");
  // No "of T": summary totals count shared-now files only, the list also holds stopped / gone / old rows (wave 15 #12).
  assert.equal(M.countText(10, false, true), "Showing 10 files so far");
  assert.equal(M.countText(60, false, false), "Showing 60 files");
  assert.equal(M.countText(1, false, false), "Showing 1 file");
  assert.equal(M.countText(0, false, false), "");
  assert.equal(M.countText(1, true, false), "1 file matches");
  assert.equal(M.countText(50, true, true), "More than 50 files match");
  assert.equal(M.initialsOf("Karan Malhotra"), "KM");
  assert.equal(M.initialsOf(""), "?");
});

test("parseStorageRow: drive_url only on Google, unknown kinds become 'file', state defaults", () => {
  const r = row({ file: { kind: "zip", drive_url: "javascript:alert(1)", state: "??" } });
  assert.equal(r.file.kind, "file");
  assert.equal(r.file.drive_url, null);
  assert.equal(r.file.state, "ok");
  assert.equal(row({ file: { drive_url: "https://drive.google.com/file/d/x/view" } }).file.drive_url, "https://drive.google.com/file/d/x/view");
  assert.equal(M.parseStoragePage({ results: [{}], next_cursor: "" }).next_cursor, null);
});

// ---- API calls (stubbed fetch; no Google) ----

interface Sent {
  url: string;
  method: string;
  body: unknown;
}
async function withFetch(answers: Array<[number, unknown]>, run: (sent: Sent[]) => Promise<void>): Promise<void> {
  setToken("t");
  const sent: Sent[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
    const [status, body] = answers.shift() ?? [200, {}];
    return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await run(sent);
  } finally {
    globalThis.fetch = real;
  }
}

test("loadDriveStatus: an old backend (404/405) answers null, so the Storage item stays hidden", async () => {
  await withFetch([[404, { detail: "Not found." }], [405, {}], [200, { enabled: true, state: "broken", google_email: "a@b.in" }]], async (sent) => {
    assert.equal(await api.loadDriveStatus(), null);
    assert.equal(await api.loadDriveStatus(), null);
    const s = await api.loadDriveStatus();
    assert.equal(s?.state, "broken");
    assert.ok(sent.every((x) => x.url.endsWith("/api/drive/")));
  });
  await withFetch([[503, { code: "drive_off", detail: "Google Drive is switched off." }]], async () => {
    const e = await api.loadDriveStatus().catch((x: unknown) => x);
    assert.ok(e instanceof ApiError);
    assert.equal(errorCode(e), "drive_off", "a 503 refusal carries its code");
  });
});

test("connect: Google's own address only; peek, finish (tap only) and disconnect hit their routes", async () => {
  await withFetch([[200, { auth_url: "https://evil.example/o" }], [200, { auth_url: "https://accounts.google.com/o/oauth2/v2/auth?x=1", expires_in: 600 }]], async (sent) => {
    await assert.rejects(api.startDriveConnect());
    assert.equal(await api.startDriveConnect(), "https://accounts.google.com/o/oauth2/v2/auth?x=1");
    assert.deepEqual(sent.map((s) => [s.method, new URL(s.url, "http://x").pathname]), [
      ["POST", "/api/drive/connect/"],
      ["POST", "/api/drive/connect/"],
    ]);
  });
  await withFetch(
    [
      [200, { google_email: "ananya@kitecrest.in" }],
      [200, { enabled: true, state: "connected", google_email: "ananya@kitecrest.in" }],
      [200, { enabled: true, state: "disconnected" }],
    ],
    async (sent) => {
      assert.equal(await api.peekDriveConnect("Pend1ng_ID_123"), "ananya@kitecrest.in");
      assert.equal((await api.finishDriveConnect("Pend1ng_ID_123")).state, "connected");
      assert.equal((await api.disconnectDrive()).state, "disconnected");
      assert.deepEqual(sent.map((s) => [new URL(s.url, "http://x").pathname, s.body]), [
        ["/api/drive/connect/peek/", { pending: "Pend1ng_ID_123" }],
        ["/api/drive/connect/finish/", { pending: "Pend1ng_ID_123" }],
        ["/api/drive/disconnect/", {}],
      ]);
    },
  );
  await withFetch([[400, { code: "pending_expired", detail: "That took too long." }], [403, { code: "not_your_pending", detail: "No." }]], async () => {
    const a = await api.finishDriveConnect("Pend1ng_ID_123").catch((x: unknown) => x);
    assert.equal(errorCode(a), "pending_expired");
    const b = await api.finishDriveConnect("Pend1ng_ID_123").catch((x: unknown) => x);
    assert.equal(errorCode(b), "not_your_pending");
    assert.equal(errorDetail(b), "No.");
  });
});

test("saveDriveRules: PUT {mode, rules}; a 400 keeps its per-row field errors", async () => {
  await withFetch([[200, { mode: "ask", version: 4, rules: [] }], [400, { "rules[0].then": ["Pick one."] }]], async (sent) => {
    const r = await api.saveDriveRules("ask", [{ kinds: ["video"], over_mb: 100, then: "pc" }]);
    assert.deepEqual(r, { mode: "ask", version: 4, rules: [] });
    assert.equal(sent[0].method, "PUT");
    assert.deepEqual(sent[0].body, { mode: "ask", rules: [{ kinds: ["video"], over_mb: 100, then: "pc" }] });
    const e = await api.saveDriveRules("drive", []).catch((x: unknown) => x);
    assert.ok(e instanceof ApiError);
    assert.equal(e.kind, "validation");
    assert.deepEqual(M.ruleErrors(e.fieldErrors).rows, { 0: "Pick one." });
  });
});

test("storage routes: summary, the keyset list, move one / many, stop, trash with C50 refusals", async () => {
  await withFetch(
    [
      [200, { totals: { files: 3, bytes: 9 }, on_drive: { files: 1, bytes: 3 }, on_pcs: { files: 2, bytes: 6, moving: 1 }, by_kind: [], google_quota: null }],
      [200, { results: [{ file: { id: "f1" } }], next_cursor: "N2" }],
      [202, { file: { id: "f1", store: "pc" }, move: { state: "requested", holder: "KARAN-PC" } }],
      [200, { requested: 1, skipped: [{ id: "f2", code: "already_on_drive" }, { bad: 1 }] }],
      [200, { file: { id: "f1", state: "stopped" } }],
      [409, { code: "not_ours", detail: "Zinwe didn't put this file in your Google Drive, so it stays there. Stop sharing it instead." }],
    ],
    async (sent) => {
      assert.equal((await api.loadStorageSummary()).on_pcs.moving, 1);
      const page = await api.listStorageFiles(M.storageQuery({ ...M.EMPTY_FILTERS, place: "g2" }, new Date(2026, 11, 23), "N1"));
      assert.equal(page.next_cursor, "N2");
      assert.equal((await api.moveToDrive("f1")).move?.holder, "KARAN-PC");
      assert.deepEqual(await api.moveManyToDrive(["f1", "f2"]), { requested: 1, skipped: [{ id: "f2", code: "already_on_drive" }] });
      assert.equal((await api.stopStorageFile("f1")).file.state, "stopped");
      const e = await api.trashInDrive("f1").catch((x: unknown) => x);
      assert.equal(errorCode(e), "not_ours");
      assert.match(errorDetail(e), /Stop sharing it instead/);
      const paths = sent.map((s) => `${s.method} ${new URL(s.url, "http://x").pathname}`);
      assert.deepEqual(paths, [
        "GET /api/storage/summary/",
        "GET /api/storage/files/",
        "POST /api/storage/files/f1/move-to-drive/",
        "POST /api/storage/move-to-drive/",
        "POST /api/storage/files/f1/stop/",
        "POST /api/storage/files/f1/trash-in-drive/",
      ]);
      const q = new URL(sent[1].url, "http://x").searchParams;
      assert.equal(q.get("chat"), "g2");
      assert.equal(q.get("cursor"), "N1");
      assert.equal(q.get("limit"), "50");
      assert.deepEqual(sent[3].body, { ids: ["f1", "f2"] });
    },
  );
  await withFetch([[500, { detail: "oops" }]], async () => {
    const e = await api.stopStorageFile("f1").catch((x: unknown) => x);
    assert.equal(errorCode(e), "", "a crash carries no body");
  });
});

test("share with file_ref (group line, owner chat, task) and Picker imports with file_id", async () => {
  await withFetch(Array.from({ length: 7 }, () => [201, {}] as [number, unknown]), async (sent) => {
    await api.shareDriveFile({ kind: "group", id: 2, name: "Design" }, "f1");
    await api.shareDriveFile({ kind: "admin", id: 7, name: "Fatima" }, "f1", "here");
    await api.shareDriveFile({ kind: "task", id: 9, name: "GST" }, "f1");
    await api.attachImported({ kind: "task", id: 9, name: "GST" }, "f9");
    const paths = sent.map((s) => new URL(s.url, "http://x").pathname);
    assert.deepEqual(paths, ["/api/chat/groups/2/messages/", "/api/devices/members/7/message/", "/api/tasks/9/attachments/", "/api/tasks/9/attachments/"]);
    const g = sent[0].body as Record<string, unknown>;
    assert.equal(g.file_ref, "f1");
    assert.equal(typeof g.client_ref, "string");
    assert.deepEqual(sent[1].body, { title: "", body: "here", file_ref: "f1", channel: "chat" });
    assert.deepEqual(sent[2].body, { file_ref: "f1" });
    assert.deepEqual(sent[3].body, { file_id: "f9" });
  });
  await withFetch([[201, [{ id: "n1" }, { id: "n2" }, { nope: 1 }]]], async (sent) => {
    assert.deepEqual(await api.importFromDrive(["g1", "g2"], { kind: "group", id: 2, name: "Design" }), ["n1", "n2"]);
    assert.deepEqual(sent[0].body, { drive_file_ids: ["g1", "g2"], target: { kind: "group", id: 2 } });
  });
});

// ---- U9: the Picker answer ----

test("Picker: only drive.file, at most 20 unique ids, never anything that isn't an id", () => {
  assert.equal(PICKER_SCOPE, "https://www.googleapis.com/auth/drive.file");
  assert.deepEqual(pickedIds({ docs: [{ id: "1AbC_d-EF" }, { id: "1AbC_d-EF" }, { id: "../x" }, { id: 5 }, {}] }), ["1AbC_d-EF"]);
  const many = { docs: Array.from({ length: 30 }, (_, i) => ({ id: `file_${String(i).padStart(3, "0")}` })) };
  assert.equal(pickedIds(many).length, PICKER_MAX);
  assert.equal(PICKER_MAX, 20);
  const picker = src("dashboard/storage/googlePicker.ts");
  assert.ok(!/localStorage|sessionStorage|authedRequest/.test(picker), "the Google token is never stored or sent to Zinwe");
});

// ---- U3a: the menu item ----

test("Storage is a menu item between Tasks and Reports, only when the backend has Drive", () => {
  assert.equal(activeFor("/app/storage"), "storage");
  assert.equal(activeFor("/app/storage/drive"), "storage");
  assert.equal(NAV_TITLE.storage, "Storage");
  const nav = src("dashboard/shell/DashNav.tsx");
  const tasks = nav.indexOf('key: "tasks"');
  const storage = nav.indexOf('key: "storage"');
  const reports = nav.indexOf('key: "reports"');
  assert.ok(tasks > 0 && storage > tasks && reports > storage, "Tasks, Storage, Reports (L69(g))");
  assert.match(nav, /\.\.\.\(storage \?/);
  const layout = src("dashboard/AppLayout.tsx");
  assert.match(layout, /drive\.status !== null && drive\.status !== undefined/);
});

// ---- ST1: privacy text ----

test("privacy: the Google Drive section with Google's Limited Use line, marked for review; version unchanged", async () => {
  const { legalDoc, LEGAL_VERSION } = await import("../src/content/legal.ts");
  const { POLICY_SUMMARIES } = await import("../src/content/site/legalSummary.ts");
  const privacy = legalDoc("privacy")!;
  const drive = privacy.sections.find((s) => s.heading === "Google Drive");
  assert.ok(drive, "a Google Drive section");
  const text = JSON.stringify(drive.blocks);
  assert.ok(
    text.includes("Zinwe's use and transfer of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements."),
  );
  for (const word of ["stops sharing", "in memory only", "direct chat", "private task", "disconnect", "files you pick"]) assert.ok(text.includes(word), word);
  assert.equal(LEGAL_VERSION, "2026-10-23", "the version is set at release (LEGAL-06), not by this lane");
  assert.match(src("content/legal.ts"), /REVIEW PENDING \(LG1\/LG7\)/);
  const sum = POLICY_SUMMARIES.find((p) => p.id === "privacy")!;
  assert.equal(sum.part?.heading, "Google Drive");
  assert.equal(sum.part?.points.length, 7, "board SiteLegal: 7 points");
  assert.match(sum.part!.points[6], /Limited Use requirements/);
});

// ---- wave 15 fixer (web-drive-a review findings) ----

test("#1 Picker: Google Docs / Sheets / Slides are left out and named, so one Doc never fails the whole import", () => {
  const answer = pickAnswer({
    docs: [
      { id: "1PdfFile_AA", name: "Quote.pdf", mimeType: "application/pdf" },
      { id: "1GoogleDoc_B", name: "Brief", mimeType: "application/vnd.google-apps.document" },
      { id: "1Sheet_CCCC", name: "Budget", mimeType: "application/vnd.google-apps.spreadsheet" },
      { id: "1Photo_DDDD", name: "site.jpg", mimeType: "image/jpeg" },
      { id: "1Folder_EEE", name: "Old", mimeType: "application/vnd.google-apps.folder" },
    ],
  });
  assert.deepEqual(answer.ids, ["1PdfFile_AA", "1Photo_DDDD"], "only files with bytes go to import-drive");
  assert.deepEqual(answer.left, ["Brief", "Budget", "Old"]);
  assert.deepEqual(pickedIds({ docs: [{ id: "1GoogleDoc_B", mimeType: "application/vnd.google-apps.presentation" }] }), []);
  assert.equal(isGoogleFormat("application/vnd.google-apps.form"), true);
  assert.equal(isGoogleFormat("application/vnd.openxmlformats-officedocument.wordprocessingml.document"), false);
  assert.equal(isGoogleFormat(undefined), false, "no mimeType from Google: sent as before (the server decides)");
  assert.match(leftOutText(["Brief", "Budget"]), /^Left out: Brief, Budget\. Google Docs, Sheets and Slides can’t be added\./);
  assert.match(leftOutText(["a", "b", "c", "d", "e"]), /^Left out: a, b, c and 2 more\./);
  assert.equal(leftOutText([]), "");
  const page = src("dashboard/storage/StoragePage.tsx");
  assert.match(page, /if \(!picked\.ids\.length\) \{\s*if \(left\.length\) setTargetErr\(`Nothing was added\. \$\{leftOutText\(left\)\}`\);/);
});

const status = (email: string) => ({ ...M.parseDriveStatus({ enabled: true, state: "connected", google_email: email }) });

test("#2/#11 drive status: a failed load is kept as an error (Retry), the next good answer clears it", async () => {
  let fail = true;
  let calls = 0;
  store.resetDriveStoreForTests(async () => {
    calls++;
    if (fail) throw new ApiError("server", 500, "Something went wrong on our side.");
    return status("a@kitecrest.in");
  });
  await store.keyDriveStatus("7");
  assert.equal(store.currentDriveStatus(), undefined, "still unknown");
  assert.ok(store.driveStatusError() instanceof ApiError, "the failure is kept for the page");
  // the same owner keyed again (shell re-render) retries because the last try failed
  fail = false;
  await store.keyDriveStatus("7");
  assert.equal(calls, 2);
  assert.equal((store.currentDriveStatus() as { google_email: string }).google_email, "a@kitecrest.in");
  assert.equal(store.driveStatusError(), undefined, "a good answer clears the error");
  // known and fine: keying again loads nothing
  assert.equal(store.keyDriveStatus("7"), null);
  // a later failure keeps the known status on screen, with the error beside it
  fail = true;
  await store.refreshDriveStatus();
  assert.equal((store.currentDriveStatus() as { google_email: string }).google_email, "a@kitecrest.in");
  assert.ok(store.driveStatusError());
  const page = src("dashboard/storage/StoragePage.tsx");
  const drivePage = src("dashboard/storage/DrivePage.tsx");
  for (const p of [page, drivePage]) {
    assert.match(p, /statusError !== undefined \? \(/, "ErrorBlock instead of a skeleton that never ends");
    assert.match(p, /onRetry=\{\(\) => void reloadStatus\(\)\}/);
    assert.match(p, /useDriveStatusPoll\(60_000\)/, "status refetched with the 60 s poll");
  }
  assert.match(src("dashboard/storage/driveStore.ts"), /addEventListener\("focus", again\)/, "retried on focus");
  store.resetDriveStoreForTests();
});

test("#15 drive status: an answer for an owner who signed out never shows for the next owner", async () => {
  const waits: Array<(s: unknown) => void> = [];
  store.resetDriveStoreForTests(() => new Promise((resolve) => waits.push(resolve as (s: unknown) => void)));
  const first = store.keyDriveStatus("1");
  // a second refresh for the same owner reuses the request in flight
  const again = store.refreshDriveStatus();
  assert.equal(waits.length, 1);
  void again;
  // owner 2 signs in while owner 1's GET /api/drive/ is still loading: a NEW request, not owner 1's
  const second = store.keyDriveStatus("2");
  assert.equal(waits.length, 2, "owner 2 does not reuse owner 1's request");
  assert.equal(store.currentDriveStatus(), undefined);
  waits[0](status("owner1@old.in"));
  await first;
  assert.equal(store.currentDriveStatus(), undefined, "owner 1's answer is dropped");
  waits[1](status("owner2@new.in"));
  await second;
  assert.equal((store.currentDriveStatus() as { google_email: string }).google_email, "owner2@new.in");
  store.resetDriveStoreForTests();
});

test("#4/#8/#13 peek: a 404 is the neutral 'step has ended' card; other failures keep Connect off with a Retry", async () => {
  const e404 = new ApiError("not_found", 404, "x", {}, null, { code: "not_your_pending", detail: "x" });
  assert.deepEqual(api.peekFailure(e404), { end: "ended" });
  assert.deepEqual(api.peekFailure(new ApiError("not_found", 404, "x")), { end: "ended" });
  assert.deepEqual(api.peekFailure(new ApiError("validation", 400, "x", {}, null, { code: "pending_expired" })), { end: "expired" });
  assert.deepEqual(api.peekFailure(new ApiError("server", 503, "x", {}, null, { code: "drive_off" })), { end: "drive_off" });
  assert.deepEqual(api.peekFailure(new ApiError("server", 500, "x")), { retry: true });
  assert.deepEqual(api.peekFailure(new ApiError("rate_limited", 429, "x", {}, 30)), { retry: true });
  assert.deepEqual(api.peekFailure(new TypeError("Failed to fetch")), { retry: true });
  const ended = M.connectErrorCard("ended");
  assert.equal(ended.title, "This step has ended");
  assert.equal(ended.retry, "Start again");
  assert.equal(ended.tone, "grey");
  assert.ok(!/another Zinwe account|safety/i.test(ended.title + ended.text + ended.quiet), "no false security warning");
  assert.equal(M.connectErrorCard("not_your_pending").title, "This step was started from another Zinwe account", "kept for finish's 403");
  const cards = src("dashboard/storage/ConnectCards.tsx");
  assert.match(cards, /disabled=\{busy \|\| !email\}/, "Connect needs the peeked email");
  assert.match(cards, /onClick=\{retryPeek\}/);
  assert.ok(!cards.includes("Connect this Google account to"), "never asks to bind an account it doesn't name");
});

test("#5 Show 50 more: a page for an old filter never joins the new filter's list", () => {
  const row = (id: string) => ({ file: { id } }) as unknown as StorageRow;
  const l = { key: "B", rows: [row("b1")], next: "C2", loadingMore: true, tick: 1 };
  assert.equal(M.appendPage(l, "A", { results: [row("a2")], next_cursor: "A3" }), l, "dropped: filters changed");
  const same = M.appendPage(l, "B", { results: [row("b1"), row("b2")], next_cursor: null });
  assert.deepEqual(same.rows.map((r) => r.file.id), ["b1", "b2"], "appended without duplicates");
  assert.equal(same.next, null);
  assert.equal(same.loadingMore, false);
  assert.equal(same.tick, 1, "other fields kept");
});

test("#6 import then attach: a refusal part way reports n of m and retries only the rest", async () => {
  const seen: string[] = [];
  const res = await api.attachEach(["n1", "n2", "n3", "n4"], async (id) => {
    seen.push(id);
    if (id === "n3") throw new ApiError("validation", 400, "A task can hold up to 20 files.");
  });
  assert.deepEqual(res.done, ["n1", "n2"]);
  assert.deepEqual(res.left, ["n3", "n4"]);
  assert.ok(res.error instanceof ApiError);
  assert.deepEqual(seen, ["n1", "n2", "n3"], "stops at the first refusal");
  const ok = await api.attachEach(["n3", "n4"], async () => undefined);
  assert.deepEqual(ok, { done: ["n3", "n4"], left: [], error: undefined });
  assert.equal(api.sameTarget({ kind: "task", id: 4, name: "a" }, { kind: "task", id: 4, name: "b" }), true);
  assert.equal(api.sameTarget({ kind: "task", id: 4, name: "a" }, { kind: "group", id: 4, name: "a" }), false);
  const page = src("dashboard/storage/StoragePage.tsx");
  assert.match(page, /if \(leftover && sameTarget\(leftover\.target, t\)\) \{\s*ids = leftover\.ids;/, "retry attaches the rest, no second import");
  assert.match(page, /\$\{added\} of \$\{total\}/);
});

test("#7 the State filter offers Gone (contract v18 §3.9.3 state=gone)", () => {
  const page = src("dashboard/storage/StoragePage.tsx");
  assert.match(page, /<option value="gone">Gone<\/option>/);
  const f = { ...M.EMPTY_FILTERS, state: "gone" as const };
  assert.equal(M.storageQuery(f, new Date(2026, 11, 23)).state, "gone");
});

test("#3/#10 privacy: the record line names the small preview picture the server keeps", async () => {
  const { legalDoc } = await import("../src/content/legal.ts");
  const { POLICY_SUMMARIES } = await import("../src/content/site/legalSummary.ts");
  const drive = legalDoc("privacy")!.sections.find((s) => s.heading === "Google Drive")!;
  assert.ok(JSON.stringify(drive.blocks).includes("and a small preview picture when the file has one"));
  assert.ok(JSON.stringify(drive.blocks).includes("do not keep the file itself"));
  const part = POLICY_SUMMARIES.find((p) => p.id === "privacy")!.part!;
  assert.match(part.points[1], /and a small preview picture when the file has one/);
  assert.match(part.points[1], /do not keep the file itself/);
});

test("#14 board DashStorage: search on its own row, no pill dot, orange Storage crumb", () => {
  const css = src("styles/dash13/storage.css");
  assert.match(css, /\.zst \.st-bar \.st-search \{ flex: 1 1 100%; \}/);
  assert.match(css, /\.zst \.st-pill::before \{ content: none; display: none; \}/);
  assert.match(css, /\.zst \.st-crumb \{[^}]*color: #A84505;/);
});
