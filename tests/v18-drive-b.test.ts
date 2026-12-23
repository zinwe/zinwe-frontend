/**
 * v1.8 web part B (lane web-drive-b): U4 upload engine + rules, U5 /drive picker, U6 task files, U7 file states + live,
 * U8 member web sends, and L83 (1), (2), (4), (5). Pure modules under node --test; the screens are checked with
 * Playwright (_tools\drive-b\). Google is never called: the upload runs against a fake `put`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkPicks, normaliseFile, tileView, type ChatFile } from "../src/lib/chatFileModel.ts";
import {
  askCopy,
  chipQuery,
  decide,
  driveChangedOf,
  driveJobFor,
  fileStateLine,
  fileStateOfEvent,
  isOnDrive,
  MENU_COPY,
  needPcText,
  needsRefetch,
  newerFile,
  parseDriveCommand,
  parseDriveConfig,
  parseFilesConfig,
  parseSearch,
  pickerChips,
  pickerMeta,
  PICKER_COPY,
  sharedWhen,
  targetBody,
  taskOpensText,
  type DriveConfig,
} from "../src/lib/driveModel.ts";
import { chunkSize, contentRange, driveIdOf, nextByte, uploadToSession, UploadFailed, type PutFn, type PutResult } from "../src/lib/driveUpload.ts";
import { TOPIC_DRIVE, TOPIC_FILES, TOPIC_LIST, groupTopic, topicsOf } from "../src/dashboard/live/topics.ts";
import { DAY_UNDO_MS, TOAST_UNDO_MS, toastPlan } from "../src/dashboard/tasks2/sheetModel.ts";
import { buildTaskCreateBody } from "../src/lib/api/taskCreateBody.ts";
import type { TeamTaskCreate, TeamTaskJson } from "../src/lib/api/teamTasks.ts";
import { ownRows, scopeQuery, SCOPE_OPTIONS } from "../src/dashboard/tasks2/ownTasksModel.ts";
import { FILES_HINT_DRIVE, fileLine, onDrive, taskFilesOf } from "../src/dashboard/tasks2/taskFileModel.ts";
import { buildDirectory, toTask, undoLeftMs, undoOf, undoSecondsShared } from "../src/dashboard/tasks2/engine.ts";

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const cfg = (over: Partial<DriveConfig> = {}): DriveConfig => ({
  connected: true,
  mode: "drive",
  version: 3,
  rules: [{ kinds: ["video"], over_mb: 100, then: "pc" }],
  never_drive: ["direct", "private_task"],
  can_hold: true,
  ...over,
});

const fileJson = (over: Record<string, unknown> = {}) => ({
  id: "f1",
  name: "Lumen-brief.pdf",
  size: 2516582,
  mime: "application/pdf",
  kind: "document",
  available: true,
  state: "ok",
  ...over,
});
const file = (over: Record<string, unknown> = {}): ChatFile => normaliseFile(fileJson(over)) as ChatFile;

// ---- GET {P} ----

test("U4: GET {P} with a drive block is read; no block (an old backend) = null, so v1.7 sends no target", () => {
  const full = parseFilesConfig({
    allowed: true,
    max_bytes: 2147483648,
    keep_days: 30,
    send: "drive",
    drive: { connected: true, mode: "ask", version: 4, rules: [{ kinds: ["video", "nope"], over_mb: 100, then: "pc" }, { kinds: [], over_mb: null, then: "weird" }], can_hold: true },
  });
  assert.equal(full.send, "drive");
  assert.equal(full.max_bytes, 2147483648);
  assert.deepEqual(full.drive?.rules, [
    { kinds: ["video"], over_mb: 100, then: "pc" },
    { kinds: [], over_mb: null, then: "pc" },
  ]);
  assert.equal(full.drive?.mode, "ask");
  assert.deepEqual(full.drive?.never_drive, ["direct", "private_task"]);
  assert.equal(parseFilesConfig({ allowed: true, max_bytes: 10 }).drive, null);
  assert.equal(parseFilesConfig(null).drive, null);
  assert.equal(parseDriveConfig("x"), null);
  assert.equal(parseDriveConfig({ connected: "yes" })?.connected, false);
});

test("U4: decide follows the server table (DR7, rules, voice notes, callers that can't hold)", () => {
  const g = { kind: "group", id: 12 } as const;
  // 1. not connected → pc (a member can't hold → refused no_drive)
  assert.deepEqual(decide(cfg({ connected: false }), "document", 10, g), { store: "pc" });
  assert.deepEqual(decide(null, "document", 10, g), { refused: "no_drive", kind: "document", overMb: null }, "no config is never a hold");
  assert.deepEqual(decide(cfg({ connected: false, can_hold: false }), "document", 10, g), { refused: "no_drive", kind: "document", overMb: null });
  // 2. DR7: direct chats, private personal tasks, a new personal task
  assert.deepEqual(decide(cfg({ mode: "drive" }), "document", 10, { kind: "direct", id: 3 }), { store: "pc" });
  assert.deepEqual(decide(cfg({ can_hold: false }), "document", 10, { kind: "direct", id: 3 }), { refused: "direct_chat", kind: "document", overMb: null });
  assert.deepEqual(decide(cfg(), "document", 10, { kind: "task", id: 9, private: true }), { store: "pc" });
  assert.deepEqual(decide(cfg({ can_hold: false }), "image", 10, { kind: "new_task", personal: true }), { refused: "private_task", kind: "image", overMb: null });
  assert.deepEqual(decide(cfg(), "image", 10, { kind: "new_task", personal: false }), { store: "drive" });
  // 3. first matching rule; size must be over over_mb MB; no match → mode
  assert.deepEqual(decide(cfg(), "video", 100 * 1048576 + 1, g), { store: "pc" });
  assert.deepEqual(decide(cfg(), "video", 100 * 1048576, g), { store: "drive" }, "exactly 100 MB is not over");
  assert.deepEqual(decide(cfg(), "document", 999 * 1048576, g), { store: "drive" });
  assert.deepEqual(decide(cfg({ mode: "ask", rules: [] }), "document", 1, g), { store: "ask" });
  assert.deepEqual(decide(cfg({ rules: [{ kinds: [], over_mb: null, then: "ask" }] }), "audio", 1, g), { store: "ask" });
  // 4. a voice note never asks
  assert.deepEqual(decide(cfg({ mode: "ask", rules: [] }), "audio", 1, g, true), { store: "drive" });
  // 5. can't hold: ask → drive, pc → refused rule_pc with the rule's size
  assert.deepEqual(decide(cfg({ mode: "ask", rules: [], can_hold: false }), "document", 1, g), { store: "drive" });
  assert.deepEqual(decide(cfg({ can_hold: false }), "video", 200 * 1048576, g), { refused: "rule_pc", kind: "video", overMb: 100 });
});

test("U4: files_need_pc words, target JSON and the ask sheet", () => {
  assert.equal(needPcText("no_drive"), "Add files from the Zinwe app on your PC.");
  assert.equal(needPcText("rule_pc", "video", 100), "Videos over 100 MB are sent from a PC.");
  assert.equal(needPcText("direct_chat"), "Files in a direct chat are sent from the Zinwe app on your PC.");
  assert.equal(needPcText("private_task"), "Files on a private task stay on your PC.");
  assert.deepEqual(targetBody({ kind: "task", id: 4, private: true }), { kind: "task", id: 4 }, "the client's private note is never sent");
  assert.deepEqual(targetBody({ kind: "new_task", personal: false }), { kind: "new_task", personal: false });
  assert.deepEqual(targetBody({ kind: "admin", id: null }), { kind: "admin", id: null });
  const two = askCopy(2, 30);
  assert.equal(two.title, "Where should these 2 files go?");
  assert.equal(two.send, "Send 2 files");
  assert.deepEqual(two.drive, ["Send to Google Drive", "Opens on any device, even when this browser is closed."]);
  assert.deepEqual(two.pc, ["Keep in this browser", "Opens for others only while Zinwe is open here. Kept for 30 days."]);
  assert.match(two.note, /“Zinwe” folder of your Google Drive\. They stay there after you stop sharing them here\./);
  assert.equal(askCopy(1, null).title, "Where should this file go?");
});

// ---- The upload engine (Google never called: a fake put) ----

function fakeGoogle(size: number, opts: { failAt?: number[]; gone?: number[]; quota?: boolean } = {}) {
  let have = 0;
  let calls = 0;
  const seen: string[] = [];
  const put: PutFn = async (url, { headers, body }): Promise<PutResult> => {
    calls += 1;
    seen.push(`${url}|${headers["Content-Range"]}`);
    if (opts.failAt?.includes(calls)) throw new TypeError("Failed to fetch");
    if (opts.gone?.includes(calls)) return { status: 404, range: null, body: null };
    if (opts.quota) return { status: 403, range: null, body: { error: { errors: [{ reason: "storageQuotaExceeded" }] } } };
    const cr = headers["Content-Range"];
    if (cr.startsWith("bytes */")) return have ? { status: 308, range: `bytes=0-${have - 1}`, body: null } : { status: 308, range: null, body: null };
    const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(cr) as RegExpExecArray;
    assert.equal(Number(m[1]), have, "each chunk starts where Google got to");
    assert.equal((body as Blob).size, Number(m[2]) - Number(m[1]) + 1);
    have = Number(m[2]) + 1;
    if (have >= size) return { status: 200, range: null, body: { id: "1AbCdEfGhIjKlMnOp" } };
    return { status: 308, range: `bytes=0-${have - 1}`, body: null };
  };
  return { put, seen, calls: () => calls };
}

const KB256 = 256 * 1024;
const noSleep = async () => undefined;

test("U4: chunk size is a multiple of 256 KiB; Range and Content-Range; the Drive id", () => {
  assert.equal(chunkSize(8388608), 8388608);
  assert.equal(chunkSize(KB256 * 3 + 5), KB256 * 3);
  assert.equal(chunkSize(10), 32 * KB256);
  assert.equal(chunkSize(null), 32 * KB256);
  assert.equal(nextByte("bytes=0-524287"), 524288);
  assert.equal(nextByte(null), 0);
  assert.equal(contentRange(0, 9, 10), "bytes 0-9/10");
  assert.equal(driveIdOf({ id: "1AbCdEfGhIjKlMnOp" }), "1AbCdEfGhIjKlMnOp");
  assert.equal(driveIdOf({ id: "short" }), null);
  assert.equal(driveIdOf({ id: "../../etc" }), null);
});

test("U4: a chunked upload sends every chunk in order and reports progress; the last answer's id comes back", async () => {
  const size = KB256 * 2 + 1000;
  const g = fakeGoogle(size);
  const progress: number[] = [];
  const id = await uploadToSession(new Blob([new Uint8Array(size)]), { session_url: "https://www.googleapis.com/upload/s1", chunk_bytes: KB256 }, { put: g.put, onProgress: (s) => progress.push(s), sleep: noSleep });
  assert.equal(id, "1AbCdEfGhIjKlMnOp");
  assert.equal(g.calls(), 3);
  assert.deepEqual(progress, [KB256, KB256 * 2, size]);
});

test("U4: after a network break it asks Google where it got to (bytes */size) and resumes from there", async () => {
  const size = KB256 * 3;
  const g = fakeGoogle(size, { failAt: [2] });
  const id = await uploadToSession(new Blob([new Uint8Array(size)]), { session_url: "https://u/s1", chunk_bytes: KB256 }, { put: g.put, sleep: noSleep });
  assert.equal(id, "1AbCdEfGhIjKlMnOp");
  assert.ok(g.seen.includes(`https://u/s1|bytes */${size}`), "a status query after the break");
  assert.equal(g.seen.filter((s) => s.endsWith(`bytes 0-${KB256 - 1}/${size}`)).length, 1, "the first chunk is not sent twice");
});

test("U4: a gone session (404) gets a new one from the server; more than the cap fails with `other`", async () => {
  const size = KB256;
  const g = fakeGoogle(size, { gone: [1] });
  let asked = 0;
  const id = await uploadToSession(new Blob([new Uint8Array(size)]), { session_url: "https://u/old", chunk_bytes: KB256 }, {
    put: g.put,
    sleep: noSleep,
    newSession: async () => {
      asked += 1;
      return { session_url: "https://u/new", chunk_bytes: KB256 };
    },
  });
  assert.equal(id, "1AbCdEfGhIjKlMnOp");
  assert.equal(asked, 1);
  assert.ok(g.seen.at(-1)?.startsWith("https://u/new|"));
  const always: PutFn = async () => ({ status: 410, range: null, body: null });
  await assert.rejects(
    uploadToSession(new Blob([new Uint8Array(10)]), { session_url: "https://u/a", chunk_bytes: KB256 }, { put: always, sleep: noSleep, maxSessions: 2, newSession: async () => ({ session_url: "https://u/b", chunk_bytes: KB256 }) }),
    (e: unknown) => e instanceof UploadFailed && e.reason === "other",
  );
});

test("U4: failures carry the reason drive/failed/ wants: quota, network after retries, cancelled", async () => {
  const q = fakeGoogle(10, { quota: true });
  await assert.rejects(uploadToSession(new Blob([new Uint8Array(10)]), { session_url: "https://u", chunk_bytes: KB256 }, { put: q.put, sleep: noSleep }), (e: unknown) => e instanceof UploadFailed && e.reason === "quota");
  const down: PutFn = async () => {
    throw new TypeError("offline");
  };
  await assert.rejects(uploadToSession(new Blob([new Uint8Array(10)]), { session_url: "https://u", chunk_bytes: KB256 }, { put: down, sleep: noSleep, retries: 2 }), (e: unknown) => e instanceof UploadFailed && e.reason === "network");
  const busy: PutFn = async () => ({ status: 503, range: null, body: null });
  await assert.rejects(uploadToSession(new Blob([new Uint8Array(10)]), { session_url: "https://u", chunk_bytes: KB256 }, { put: busy, sleep: noSleep, retries: 1 }), (e: unknown) => e instanceof UploadFailed && e.reason === "network");
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(uploadToSession(new Blob([new Uint8Array(10)]), { session_url: "https://u", chunk_bytes: KB256 }, { put: q.put, signal: ctrl.signal, sleep: noSleep }), (e: unknown) => e instanceof UploadFailed && e.reason === "cancelled");
  const noId: PutFn = async () => ({ status: 200, range: null, body: {} });
  await assert.rejects(uploadToSession(new Blob([new Uint8Array(10)]), { session_url: "https://u", chunk_bytes: KB256 }, { put: noId, sleep: noSleep }), (e: unknown) => e instanceof UploadFailed && e.reason === "other");
});

test("U4: the session URL is never stored: the engine and the store keep it in memory only", () => {
  for (const f of ["src/lib/driveUpload.ts", "src/dashboard/chat/driveStore.ts", "src/dashboard/chat/useAttach.ts", "src/lib/api/driveFiles.ts"]) {
    const s = src(f);
    assert.ok(!/localStorage|sessionStorage|indexedDB/.test(s), `${f} stores nothing`);
    assert.ok(!/console\.(log|info|warn|error)\([^)]*session/.test(s), `${f} never logs a session`);
  }
});

test("U4: old backend = v1.7 exactly: no drive block means registerChatFile without target, and the member web can't send", () => {
  const a = src("src/dashboard/chat/useAttach.ts");
  assert.match(a, /const viaDrive = !!\(target && drive\);/);
  assert.match(a, /made = await registerChatFile\(base, c\.signal\);/);
  // The member menu says to send from the PC when Drive is off.
  assert.match(a, /!driveOn \? MENU_COPY\.driveOff/);
  assert.match(MENU_COPY.driveOff, /^Send files from your PC\. Open the Zinwe app there to add a file\./);
});

// ---- FileJSON additions and the state lines (U7) ----

test("U7: normaliseFile reads store / drive / opens / state_at / stopped_by; an old shape leaves them null", () => {
  const d = file({ store: "drive", drive: { state: "ready" }, opens: "anywhere", state_at: "2026-12-10T09:31:12Z", stopped_by: null });
  assert.equal(d.store, "drive");
  assert.equal(d.drive_state, "ready");
  assert.equal(d.opens, "anywhere");
  assert.equal(d.state_at, "2026-12-10T09:31:12Z");
  assert.ok(isOnDrive(d));
  const old = file();
  assert.equal(old.store, null);
  assert.equal(old.drive_state, null);
  assert.equal(old.opens, null);
  assert.equal(file({ drive: { state: "nonsense" } }).drive_state, null);
  assert.equal(file({ stopped_by: "owner", state: "stopped", available: false }).stopped_by, "owner");
});

test("U7: every file card state line (boards c-5, c-6, mc-4)", () => {
  const ctx = { sender: "Priya", mine: false, heldHere: false, company: "Kitecrest Digital", ownerName: "Ananya (you)" };
  assert.equal(fileStateLine(file(), ctx), null, "a v1.7 file renders exactly as before");
  assert.deepEqual(fileStateLine(file({ store: "drive", drive: { state: "ready" }, opens: "anywhere" }), ctx), { tone: "drive", text: "On Drive · opens anywhere", sub: null, progress: null, noDownload: false });
  assert.equal(fileStateLine(file({ store: "pc", drive: null, opens: "holder_online" }), ctx)?.text, "Opens while Priya’s PC is on");
  assert.equal(fileStateLine(file({ store: "pc", drive: null, opens: "holder_online" }), { ...ctx, mine: true, heldHere: true })?.text, "Kept in this browser · opens while Zinwe is open here");
  const up = fileStateLine(file({ store: "pc", drive: { state: "uploading" }, opens: "holder_online" }), { ...ctx, mine: true, uploading: 0.42 });
  assert.deepEqual([up?.tone, up?.text, up?.progress], ["upload", "Uploading to Drive 42%", 0.42]);
  assert.equal(fileStateLine(file({ store: "pc", drive: { state: "uploading" }, opens: "holder_online" }), ctx)?.text, "Opens while Priya’s PC is on", "a receiver sees where it opens now");
  const off = fileStateLine(file({ store: "drive", drive: { state: "off" }, opens: "no" }), ctx);
  assert.equal(off?.text, "Drive isn’t connected");
  assert.equal(off?.sub, "This file is in Kitecrest Digital’s Google Drive, which isn’t connected now.");
  assert.equal(off?.noDownload, true, "no Download on a Drive-off card");
  const offMember = fileStateLine(file({ store: "drive", drive: { state: "off" }, opens: "no" }), { ...ctx, ownerName: "Ananya", member: true });
  assert.equal(offMember?.sub, "This file is in Kitecrest Digital’s Google Drive, which isn’t connected now. Ananya can connect it again.");
  const stopped = fileStateLine(file({ state: "stopped", available: false, stopped_by: "owner" }), ctx);
  assert.deepEqual([stopped?.text, stopped?.sub], ["Not shared any more.", "Stopped by Ananya (you) on the Storage page."]);
  assert.equal(fileStateLine(file({ state: "stopped", available: false, stopped_by: "sender" }), ctx), null, "a sender's stop stays v1.7's grey card");
  assert.equal(fileStateLine(file({ store: "pc", drive: { state: "failed" }, opens: "holder_online" }), ctx)?.text, "Opens while Priya’s PC is on");
  assert.equal(fileStateLine(file({ store: "pc", drive: { state: "requested" }, opens: "holder_online" }), ctx)?.text, "Waiting to move to Drive");
});

test("U7: G3 applies a file state only when its state_at is newer or equal", () => {
  const held = file({ state_at: "2026-12-10T09:30:00Z", drive: { state: "uploading" } });
  const newer = file({ state_at: "2026-12-10T09:31:00Z", drive: { state: "ready" } });
  const older = file({ state_at: "2026-12-10T09:29:00Z", drive: { state: "failed" } });
  assert.equal(newerFile(held, newer), newer);
  assert.equal(newerFile(held, older), held);
  assert.equal(newerFile(held, file({ state_at: "2026-12-10T09:30:00Z", drive: { state: "ready" } }))?.drive_state, "ready", "equal wins (≥)");
  assert.equal(newerFile(file(), newer), newer, "an unstamped held file takes a stamped one");
  assert.equal(newerFile(held, file()), held, "an unstamped event never replaces a stamped file");
  assert.equal(newerFile(held, file({ id: "other", state_at: "2030-01-01T00:00:00Z" })), held, "another file is ignored");
});

test("U7: live: G3 takes only line.file (no thread reload, never 'edited'); drive.changed and file.drive_job", () => {
  const g3 = { conversation_id: 12, reason: "file_state", line: { id: 5, body: "changed?", edited_at: "x", file: fileJson({ state_at: "2026-12-10T09:31:00Z", drive: { state: "ready" } }) } };
  assert.deepEqual(topicsOf("chat.message.edited", g3), [TOPIC_FILES]);
  assert.equal(fileStateOfEvent("chat.message.edited", g3)?.drive_state, "ready");
  // A cut event (no file) reloads the thread as before; a normal edit too.
  assert.deepEqual(topicsOf("chat.message.edited", { conversation_id: 12, reason: "file_state", line_id: 5 }), [TOPIC_LIST, groupTopic(12)]);
  assert.deepEqual(topicsOf("chat.message.edited", { conversation_id: 12, line: { id: 5 } }), [TOPIC_LIST, groupTopic(12)]);
  assert.equal(fileStateOfEvent("chat.message.edited", { line: { file: fileJson() } }), null, "only reason file_state");
  assert.equal(fileStateOfEvent("task.upsert", { reason: "file_state", file: fileJson({ id: "t1" }) })?.id, "t1");
  assert.deepEqual(topicsOf("drive.changed", { connected: true, rules_version: 4 }), [TOPIC_DRIVE]);
  const ev = driveChangedOf("drive.changed", { connected: true, state: "connected", files_send: "drive", rules_version: 4 });
  assert.deepEqual(ev, { connected: true, rulesVersion: 4, filesSend: "drive" });
  const held = parseFilesConfig({ drive: { connected: true, mode: "drive", version: 3, rules: [], can_hold: true } });
  assert.equal(needsRefetch(held, { connected: true, rulesVersion: 4 }), true);
  assert.equal(needsRefetch(held, { connected: true, rulesVersion: 3 }), false);
  assert.equal(needsRefetch(held, { connected: false, rulesVersion: 3 }), true, "a disconnect refetches");
  assert.equal(needsRefetch(parseFilesConfig({}), { connected: false, rulesVersion: 0 }), false);
  assert.equal(driveJobFor("file.drive_job", { file_id: "u1", holder: "b7.abc" }, "b7.abc"), "u1");
  assert.equal(driveJobFor("file.drive_job", { file_id: "u1", holder: "b7.other" }, "b7.abc"), null, "only this browser's jobs");
  assert.equal(driveJobFor("drive.changed", { file_id: "u1", holder: "b7.abc" }, "b7.abc"), null);
});

// ---- /drive and the picker (U5a / U5b) ----

test("U5: /drive in a composer", () => {
  assert.equal(parseDriveCommand("/drive lumen"), "lumen");
  assert.equal(parseDriveCommand("/drive"), "");
  assert.equal(parseDriveCommand("/dr"), "");
  assert.equal(parseDriveCommand("/"), "", "a bare / offers /drive in the menu (board c-2)");
  assert.equal(parseDriveCommand("/task fix"), null);
  assert.equal(parseDriveCommand("/dr lumen"), null, "the word must be complete before a search");
  assert.equal(parseDriveCommand("hello /drive"), null);
  assert.equal(parseDriveCommand("/DRIVE Brief"), "Brief");
});

test("U5: picker chips (no Videos on a task, L38), rows, meta line and words", () => {
  assert.deepEqual(pickerChips(false).map(([, l]) => l), ["All", "Documents", "Photos", "Videos"]);
  assert.deepEqual(pickerChips(true).map(([, l]) => l), ["All", "Documents", "Photos"]);
  assert.equal(chipQuery("all"), "");
  assert.equal(chipQuery("image"), "image");
  const answer = {
    results: [
      { file: fileJson({ id: "a", name: "Lumen-brief.pdf", size: 2516582 }), place: { kind: "group", id: 12, name: "Design" }, shared_at: "2026-12-10T10:12:00" },
      { file: fileJson({ id: "a" }), place: { kind: "group", id: 12, name: "Design" }, shared_at: "x" },
      { file: fileJson({ id: "v", name: "lumen-unboxing.mp4", kind: "video", mime: "video/mp4" }), place: { kind: "group", id: 12, name: "Design" }, shared_at: "2026-12-06T10:00:00" },
      { file: null },
    ],
  };
  const rows = parseSearch(answer);
  assert.deepEqual(rows.map((r) => r.file.id), ["a", "v"], "one row per file, bad rows skipped");
  assert.deepEqual(parseSearch(answer, true).map((r) => r.file.id), ["a"], "tasks: no videos");
  const now = new Date(2026, 11, 10, 15, 0).getTime();
  assert.equal(pickerMeta({ ...rows[0], shared_at: new Date(2026, 11, 10, 10, 12).toISOString() }, now), "2.4 MB · Design · today, 10:12 AM");
  assert.equal(sharedWhen(new Date(2026, 11, 9, 16, 10).toISOString(), now), "yesterday, 4:10 PM");
  assert.equal(sharedWhen(new Date(2026, 10, 6, 9, 0).toISOString(), new Date(2026, 10, 10, 9).getTime()), "Fri 6 Nov");
  assert.equal(PICKER_COPY.title, "From Google Drive");
  assert.equal(PICKER_COPY.empty, "No Drive files yet");
  assert.equal(PICKER_COPY.foot, "Only files you can already open in Zinwe. Nothing else in your Google Drive is listed.");
  assert.match(PICKER_COPY.footMember, /the company’s Google Drive/);
  assert.equal(MENU_COPY.fromDriveHint, "Files already shared in Zinwe");
  assert.equal(MENU_COPY.memberComputer("Kitecrest Digital"), "Goes to Kitecrest Digital’s Google Drive. Opens anywhere.");
});

test("U5a/U5b: picks post with file_ref everywhere (group line, admin chat, task thread, member web, tasks)", () => {
  assert.match(src("src/dashboard/chat/groupsSource.ts"), /ref \? \{ body, reply_to: replyTo, file_ref: fileId \} : \{ body, reply_to: replyTo, file_id: fileId \}/);
  assert.match(src("src/dashboard/chat/ChatComposer.tsx"), /\.\.\.\(ref \? \{ file_ref: fileId \} : \{ file_id: fileId \}\)/);
  assert.match(src("src/dashboard/components/TaggedComposer.tsx"), /\.\.\.\(ref \? \{ file_ref: fileId \} : \{ file_id: fileId \}\)/);
  assert.match(src("src/dashboard/chat/TaskThread.tsx"), /file_ref: file\.id,\s+about_task: t\.id/);
  assert.match(src("src/member/pages/MemberChatPage.tsx"), /isRef \? \{ file_ref: fileId \} : \{ file_id: fileId \}/);
  assert.match(src("src/lib/api/tasksV2.ts"), /ref \? \{ file_ref: fileId \} : \{ file_id: fileId \}/);
  // The docked group window is the same ChatComposer; the docked person window has /drive too.
  assert.match(src("src/dashboard/float/GroupWindowBody.tsx"), /<ChatComposer/);
  assert.match(src("src/dashboard/components/TaggedComposer.tsx"), /openPicker\(driveCmd \?\? "", true\)/);
});

// ---- Picks, tiles, task files (U6) ----

test("U6: picks are capped per tray (20 on a task) and the member tile shows the Drive %", () => {
  const files = Array.from({ length: 25 }, (_, i) => ({ name: `f${i}.pdf`, size: 10 }));
  const twenty = checkPicks(files, 0, 1e9, 20);
  assert.equal(twenty.take.length, 20);
  assert.deepEqual(twenty.notes, [{ name: "", text: "You can add up to 20 files." }]);
  assert.equal(checkPicks(files, 0, 1e9).take.length, 10, "chat keeps 10");
  assert.equal(checkPicks(files, 0, 1e9).notes[0].text, "You can send up to 10 files at a time.");
  assert.deepEqual(tileView({ s: "uploading", progress: 0.42 }, 100), { note: "Uploading to Drive 42%", error: false, ring: 0.42, busy: true });
});

test("U6: task create sends attachment_refs beside attachment_ids, both inside the 20", () => {
  const base: TeamTaskCreate = { title: "A", note: "", due_at: null, priority: "normal", member_ids: [9], group_id: null, post_in_group: false, mode: "all", in_order: false, repeat: "", steps: [] };
  assert.equal("attachment_refs" in buildTaskCreateBody(base), false);
  assert.deepEqual(buildTaskCreateBody({ ...base, attachment_refs: ["r1"] }).attachment_refs, ["r1"]);
  const both = buildTaskCreateBody({ ...base, attachment_ids: Array.from({ length: 18 }, (_, i) => `f${i}`), attachment_refs: ["r1", "r2", "r3"] });
  assert.equal(both.attachment_ids?.length, 18);
  assert.deepEqual(both.attachment_refs, ["r1", "r2"]);
  assert.equal("attachment_refs" in buildTaskCreateBody({ ...base, attachment_ids: Array.from({ length: 20 }, (_, i) => `f${i}`), attachment_refs: ["r1"] }), false);
  const form = src("src/dashboard/tasks2/TaskForm.tsx");
  assert.match(form, /target: \{ kind: "new_task", personal: false \}, forTask: true, maxFiles: 20/);
  assert.match(form, /attachment_refs: fileIds\.filter\(\(x\) => x\.ref\)/);
});

test("U6: a task file on Drive: badge, 'Opens anywhere', Drive off; the v1.8 hint", () => {
  const files = taskFilesOf({
    attachments: [
      { ...fileJson({ id: "d", store: "drive", drive: { state: "ready" }, opens: "anywhere" }), added_by: "owner" },
      { ...fileJson({ id: "p", size: 412 * 1048576, store: "pc", opens: "holder_online", sender: { name: "Priya Nair", first_name: "Priya" } }), added_by: "member", by_member_id: 4 },
      { ...fileJson({ id: "o", store: "drive", drive: { state: "off" }, opens: "no" }), added_by: "owner" },
    ] as never,
  });
  assert.equal(onDrive(files[0]), true);
  assert.equal(fileLine(files[0], { first: "", off: false }), "2.4 MB · from you · Opens anywhere");
  assert.equal(fileLine(files[1], { first: "Priya", off: false }), "412 MB · from Priya · Opens while Priya’s PC is on");
  assert.equal(fileLine(files[2], { first: "", off: false }), "2.4 MB · from you · Drive isn’t connected");
  assert.equal(taskOpensText(files[0], "", true), "Opens anywhere");
  assert.equal(FILES_HINT_DRIVE, "Files on Google Drive open on any device and are kept. Other files open while that PC or browser is on, for 30 days. Up to 20 files, no videos.");
  const panel = src("src/dashboard/tasks2/TaskFiles.tsx");
  assert.match(panel, /target: \{ kind: "task", id: t\.id \}, forTask: true/);
  assert.match(panel, /team\.act\.attach\(t\.id, fileId, ref\)/);
});

test("U8: member web: Drive sends when files_send = drive; private 1:1 and new personal tasks take Drive picks only", () => {
  const chat = src("src/member/pages/MemberChatPage.tsx");
  assert.match(chat, /useAttach\(\{ route: "member", target: me\.files_send === "drive" \? target : null/);
  assert.match(chat, /kind: conv\.kind === "direct" \? "direct" : "group"/);
  const tasks = src("src/member/pages/MemberTasksPage.tsx");
  assert.match(tasks, /target: filesSend === "drive" \? \{ kind: "new_task", personal: true \} : null, forTask: true/);
  assert.match(tasks, /attachment_refs: refs/);
  // L36: the member web still records nothing (the mic button only explains).
  assert.ok(!/getUserMedia|MediaRecorder/.test(chat));
  const a = src("src/dashboard/chat/useAttach.ts");
  assert.match(a, /const localOn = member \? driveOn && !privatePlace : true;/);
  assert.match(MENU_COPY.privateOff, /^Private chats don’t use Google Drive/);
});

// ---- L83 ----

test("L83 (1): every toast with an Undo is 3 s, QuickAdd 'Sent to … · Undo' included; its words unchanged", () => {
  assert.equal(TOAST_UNDO_MS, 3000);
  assert.equal(TOAST_UNDO_MS, DAY_UNDO_MS);
  assert.deepEqual(toastPlan("Sent to Ravi · due today 5:00 PM.", true), { ms: 3000, text: "Sent to Ravi · due today 5:00 PM." });
  assert.equal(toastPlan("Saved.", false).ms, 4500, "no Undo keeps its own timing");
});

test("L83 (2): the docked group window composer takes DashChat's composer rules, scoped to the window", () => {
  const css = src("src/styles/dash13/chat.css");
  for (const cls of ["cbox", "cv-text", "csend", "cicon", "cv-drow", "cv-tools", "cv-slash", "cv-replying"]) {
    assert.match(css, new RegExp(`:is\\(:where\\(\\.zd\\) \\.zp-chat, \\.zf-wcomp\\) \\.${cls}\\b`), cls);
  }
  assert.ok(!/:is\(:where\(\.zd\) \.zp-chat, \.zf-wcomp\) \.cv-compose/.test(css), "the window keeps its own padding");
  assert.match(src("src/styles/dash13/float.css"), /\.zf-wcomp > \.cv-compose \{/);
});

const dir = buildDirectory([{ id: 4, name: "Priya Nair", role: "designer", is_active: true, device: null }] as never, [], [], "Ananya Rao");
const taskRaw = (o: Partial<TeamTaskJson> = {}) =>
  ({ id: 7, title: "Send the quote", note: "", due_at: null, priority: "normal", status: "approved", mode: "all", in_order: false, created_at: "2026-12-22T09:00:00Z", updated_at: "2026-12-22T09:59:00Z", people: [{ member_id: 4, state: "finished" }], steps: [], activity: [], kind: "assigned", ...o }) as TeamTaskJson;

test("L83 (4): one undo countdown: the list's task and the Day board's copy of it count to the same moment", () => {
  const raw = taskRaw({ my_undo: { activity_id: 901, action: "approved", until: "2030-01-01T00:00:00Z", seconds_left: 120 } });
  const listTask = toTask(raw, dir, Date.now());
  const boardCopy = { ...raw, board: { lane: "done", rank: null, placed: false } } as TeamTaskJson;
  assert.equal(undoOf(boardCopy)?.deadline, listTask.myUndo?.deadline, "same deadline for a copy of the same answer");
  const left = undoSecondsShared(boardCopy);
  assert.ok(left === Math.ceil(undoLeftMs(listTask) / 1000) || left === Math.ceil(undoLeftMs(listTask) / 1000) + 1);
  assert.ok(left > 115 && left <= 120);
  assert.equal(undoSecondsShared(taskRaw()), 0);
  const day = src("src/dashboard/tasks2/DayBoard.tsx");
  assert.match(day, /undoSecondsShared\(x\.raw\)/);
  assert.match(day, /undoLabel\(left \* 1000\)/);
  assert.ok(!/undoSecondsLeft\(/.test(day), "the board no longer runs its own clock");
});

test("L83 (5): the scope select: Tasks you sent / Their own tasks (read-only, private never shown)", () => {
  assert.deepEqual(SCOPE_OPTIONS.map(([, l]) => l), ["Tasks you sent", "Their own tasks"]);
  assert.deepEqual(scopeQuery("own"), { scope: "personal", status: "all" });
  assert.deepEqual(scopeQuery("sent"), { scope: "assigned", status: "all" });
  const rows = ownRows([
    taskRaw({ id: 1, kind: "personal", title: "Book the van", member_id: 4, member_name: "Priya Nair", status: "todo" as never, ...({ visibility: "owner_can_read" } as object) }),
    taskRaw({ id: 2, kind: "personal", title: "Secret", ...({ visibility: "private" } as object) }),
    taskRaw({ id: 3, kind: "assigned", title: "Assigned" }),
    taskRaw({ id: 4, kind: "personal", title: "Gone", ...({ removed: true } as object) }),
  ]);
  assert.deepEqual(rows.map((r) => r.id), [1]);
  assert.equal(rows[0].memberId, 4);
  assert.equal(rows[0].done, false);
  assert.match(src("src/dashboard/pages/TasksPage.tsx"), /aria-label="Whose tasks"/);
});
