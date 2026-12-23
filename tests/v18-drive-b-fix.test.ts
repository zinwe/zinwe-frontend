/**
 * Wave 15 fixer for lane web-drive-b (v1.8 web part B): behaviour tests for the review findings. Pure modules under
 * node --test with injected fakes (no browser, no Google): the upload engine's stalls / offline wait / resume, the
 * Drive runtime (config cache, one run per file, done retries), the composer's send orchestration (ask cancel, refusals,
 * member upload-then-post, Retry without a second register, wrong_target, store_choice_required, client_ref reuse),
 * the Drive-off state with a PC copy, own tasks (due, cursor walk, visibility), member files text and L83 (1) timings.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { normaliseFile, type ChatFile } from "../src/lib/chatFileModel.ts";
import { fileStateLine, parseFilesConfig, taskOpensText, type DriveConfig, type FilesConfig } from "../src/lib/driveModel.ts";
import { uploadToSession, newProgress, UploadFailed, type PutFn, type PutResult } from "../src/lib/driveUpload.ts";
import { createConfigCache, createOnce, finishUpload, isDefinitive, isOldBackend, runUpload } from "../src/lib/driveRuntime.ts";
import { DRIVE_FAILED, runSend, type ErrorFacts, type SendDeps, type SendItem } from "../src/dashboard/chat/attachSend.ts";
import { fileLine, type TaskFile } from "../src/dashboard/tasks2/taskFileModel.ts";
import { dueMs, ownRows } from "../src/dashboard/tasks2/ownTasksModel.ts";
import { walkPages, type PageJson } from "../src/lib/api/tasksV2Model.ts";
import { toastMs, UNDO_TOAST_MS } from "../src/dashboard/ui/toastTiming.ts";
import { DAY_UNDO_MS, TOAST_UNDO_MS } from "../src/dashboard/tasks2/sheetModel.ts";
import { filesText, toMemberTask, type TaskJSON } from "../src/member/model.ts";
import type { TeamTaskJson } from "../src/lib/api/teamTasks.ts";

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const KB256 = 256 * 1024;
const noSleep = async () => undefined;
const file = (over: Record<string, unknown> = {}): ChatFile =>
  normaliseFile({ id: "f1", name: "Lumen-brief.pdf", size: 2516582, mime: "application/pdf", kind: "document", available: true, state: "ok", ...over }) as ChatFile;

// ---- #1: Drive off, but the sender's copy still opens ----

test("#1: drive.state off + opens holder_online = the PC line with Download kept; off + no = Drive isn't connected, no Download", () => {
  const ctx = { sender: "Priya", mine: false, heldHere: false, company: "Kitecrest Digital", ownerName: "Ananya (you)" };
  const pc = fileStateLine(file({ store: "drive", drive: { state: "off" }, opens: "holder_online" }), ctx);
  assert.equal(pc?.text, "Opens while Priya’s PC is on");
  assert.equal(pc?.noDownload, false, "Download stays: the PC copy still opens");
  assert.equal(pc?.tone, "pc");
  const mineHere = fileStateLine(file({ store: "drive", drive: { state: "off" }, opens: "holder_online" }), { ...ctx, mine: true, heldHere: true });
  assert.equal(mineHere?.text, "Kept in this browser · opens while Zinwe is open here");
  assert.equal(mineHere?.noDownload, false);
  const none = fileStateLine(file({ store: "drive", drive: { state: "off" }, opens: "no" }), ctx);
  assert.deepEqual([none?.text, none?.noDownload], ["Drive isn’t connected", true]);
  assert.equal(taskOpensText(file({ store: "drive", drive: { state: "off" }, opens: "holder_online" }), "Priya", false), "Opens while Priya’s PC is on");
  assert.equal(taskOpensText(file({ store: "drive", drive: { state: "off" }, opens: "no" }), "Priya", false), "Drive isn’t connected");
  const tf = (over: Record<string, unknown>): TaskFile => ({ ...file(over), addedBy: "member", byMemberId: 4, addedAt: null });
  assert.match(fileLine(tf({ store: "drive", drive: { state: "off" }, opens: "holder_online" }), { first: "Priya", off: false }), /Opens while Priya’s PC is on$/);
  assert.match(fileLine(tf({ store: "drive", drive: { state: "off" }, opens: "no" }), { first: "Priya", off: false }), /Drive isn’t connected$/);
});

// ---- #2, #19: a 308 that makes no progress ----

test("#2/#19: a 308 that never moves forward fails with `other` (no_progress) after a few tries, never loops", async () => {
  let calls = 0;
  const stuck: PutFn = async () => {
    calls += 1;
    return { status: 308, range: "bytes=0-262143", body: null };
  };
  // The first chunk is accepted (0-262143), then Google keeps answering the same Range.
  await assert.rejects(
    uploadToSession(new Blob([new Uint8Array(KB256 * 3)]), { session_url: "https://u/s", chunk_bytes: KB256 }, { put: stuck, sleep: noSleep }),
    (e: unknown) => e instanceof UploadFailed && e.reason === "other" && e.message === "no_progress",
  );
  assert.ok(calls <= 6, `bounded: ${calls} PUTs`);
  calls = 0;
  const noRange: PutFn = async () => {
    calls += 1;
    return { status: 308, range: null, body: null }; // Range not readable cross-origin
  };
  await assert.rejects(
    uploadToSession(new Blob([new Uint8Array(KB256 * 2)]), { session_url: "https://u/s", chunk_bytes: KB256 }, { put: noRange, sleep: noSleep }),
    (e: unknown) => e instanceof UploadFailed && e.reason === "other",
  );
  assert.ok(calls <= 4, `a null Range gets a status query, then stops: ${calls} PUTs`);
});

test("#19: a 2-chunk session with a readable Range finishes; one null-Range answer is healed by the status query", async () => {
  const size = KB256 * 2;
  let have = 0;
  let hideOnce = true;
  const seen: string[] = [];
  const put: PutFn = async (_url, { headers }): Promise<PutResult> => {
    const cr = headers["Content-Range"];
    seen.push(cr);
    if (cr.startsWith("bytes */")) return { status: 308, range: have ? `bytes=0-${have - 1}` : null, body: null };
    const m = /bytes (\d+)-(\d+)\//.exec(cr) as RegExpExecArray;
    have = Number(m[2]) + 1;
    if (have >= size) return { status: 200, range: null, body: { id: "1AbCdEfGhIjKlMnOp" } };
    if (hideOnce) {
      hideOnce = false;
      return { status: 308, range: null, body: null };
    }
    return { status: 308, range: `bytes=0-${have - 1}`, body: null };
  };
  const id = await uploadToSession(new Blob([new Uint8Array(size)]), { session_url: "https://u/s", chunk_bytes: KB256 }, { put, sleep: noSleep });
  assert.equal(id, "1AbCdEfGhIjKlMnOp");
  assert.deepEqual(seen, [`bytes 0-${KB256 - 1}/${size}`, `bytes */${size}`, `bytes ${KB256}-${size - 1}/${size}`]);
});

// ---- #13: offline / tab asleep, and Retry resumes the same session ----

test("#13: offline, a failed chunk waits for the browser without using a retry, then resumes with a status query", async () => {
  const size = KB256 * 2;
  let have = 0;
  let calls = 0;
  let offline = false;
  const seen: string[] = [];
  const put: PutFn = async (_u, { headers }) => {
    calls += 1;
    const cr = headers["Content-Range"];
    seen.push(cr);
    if (calls === 2) {
      offline = true;
      throw new TypeError("Failed to fetch");
    }
    if (cr.startsWith("bytes */")) return { status: 308, range: `bytes=0-${have - 1}`, body: null };
    const m = /bytes (\d+)-(\d+)\//.exec(cr) as RegExpExecArray;
    have = Number(m[2]) + 1;
    return have >= size ? { status: 200, range: null, body: { id: "1AbCdEfGhIjKlMnOp" } } : { status: 308, range: `bytes=0-${have - 1}`, body: null };
  };
  let waited = 0;
  const id = await uploadToSession(new Blob([new Uint8Array(size)]), { session_url: "https://u/s", chunk_bytes: KB256 }, {
    put,
    retries: 0, // no retries at all: only the wait can carry it through
    sleep: noSleep,
    paused: () => offline,
    waitReady: async () => {
      waited += 1;
      offline = false;
    },
  });
  assert.equal(id, "1AbCdEfGhIjKlMnOp");
  assert.equal(waited, 1);
  assert.equal(seen[2], `bytes */${size}`, "after the wait it asks Google where it got to");
});

test("#13: a Retry with the kept progress resumes the SAME session from where Google got to (no byte 0, no new session)", async () => {
  const size = KB256 * 3;
  let have = 0;
  let down = false;
  const seen: string[] = [];
  const put: PutFn = async (url, { headers }) => {
    const cr = headers["Content-Range"];
    seen.push(`${url}|${cr}`);
    if (down) throw new TypeError("Failed to fetch");
    if (cr.startsWith("bytes */")) return { status: 308, range: `bytes=0-${have - 1}`, body: null };
    const m = /bytes (\d+)-(\d+)\//.exec(cr) as RegExpExecArray;
    have = Number(m[2]) + 1;
    if (have === KB256) down = true; // the network goes after the first chunk
    return have >= size ? { status: 200, range: null, body: { id: "1AbCdEfGhIjKlMnOp" } } : { status: 308, range: `bytes=0-${have - 1}`, body: null };
  };
  const progress = newProgress({ session_url: "https://u/one", chunk_bytes: KB256 });
  const blob = new Blob([new Uint8Array(size)]);
  await assert.rejects(uploadToSession(blob, progress.session, { put, progress, retries: 1, sleep: noSleep }), (e: unknown) => e instanceof UploadFailed && e.reason === "network");
  assert.equal(progress.at, KB256, "the handle remembers where it got to");
  down = false;
  let opened = 0;
  const id = await uploadToSession(blob, progress.session, { put, progress, resume: true, sleep: noSleep, newSession: async () => ((opened += 1), { session_url: "https://u/two", chunk_bytes: KB256 }) });
  assert.equal(id, "1AbCdEfGhIjKlMnOp");
  assert.equal(opened, 0, "no new session");
  const after = seen.slice(seen.lastIndexOf(`https://u/one|bytes */${size}`));
  assert.equal(after[0], `https://u/one|bytes */${size}`, "Retry starts with a status query on the same session");
  assert.ok(!after.slice(1).some((s) => s.includes(`bytes 0-`)), "byte 0 is never sent again");
});

// ---- #3, #16, #18: GET {P} cache ----

const cfgOf = (version: number, connected = true): FilesConfig => ({ ...parseFilesConfig({ allowed: true }), drive: { connected, mode: "drive", version, rules: [], never_drive: [], can_hold: true } as DriveConfig });

test("#3/#16: a failed GET {P} is not kept (the next use asks again); a real answer is kept; 403/404/405 = an old backend", async () => {
  let calls = 0;
  let fail = true;
  const cache = createConfigCache<"owner">(async () => {
    calls += 1;
    if (fail) throw Object.assign(new Error("offline"), { status: 0 });
    return cfgOf(3);
  });
  await assert.rejects(cache.load("owner"));
  assert.equal(cache.get("owner"), null, "nothing pinned after a blip");
  fail = false;
  const cfg = await cache.load("owner");
  assert.equal(cfg.drive?.version, 3);
  await cache.load("owner");
  assert.equal(calls, 2, "a kept answer is not fetched again");
  assert.ok(isOldBackend(404) && isOldBackend(405) && isOldBackend(403));
  assert.ok(!isOldBackend(500) && !isOldBackend(0) && !isOldBackend(429) && !isOldBackend(401));
  // getFilesConfig turns only those into "no Drive" and throws the rest.
  assert.match(src("src/lib/api/driveFiles.ts"), /if \(!signal\?\.aborted && e instanceof ApiError && isOldBackend\(e\.status\)\) return parseFilesConfig\(null\);\n    throw e;/);
});

test("#3: sign-out (reset) forgets the config and drops an answer still on its way for the old account", async () => {
  let release: (c: FilesConfig) => void = () => undefined;
  const cache = createConfigCache<"member">(() => new Promise<FilesConfig>((res) => (release = res)));
  const pending = cache.load("member");
  cache.reset("member");
  release(cfgOf(9));
  await pending;
  assert.equal(cache.get("member"), null, "the old account's answer is never stored");
  // The store resets on a token change (owner and member).
  const store = src("src/dashboard/chat/driveStore.ts");
  assert.match(store, /subscribeToken\(\(token\) => \{\n {2}if \(token !== lastOwner\) forgetAll\("owner"\);/);
  assert.match(store, /subscribeMemberToken\(\(token\) => \{\n {2}if \(token !== lastMember\) forgetAll\("member"\);/);
});

test("#18: forced refetches are coalesced (one in flight + one queued) and a lower rules version never wins", async () => {
  const answers: Array<(c: FilesConfig) => void> = [];
  let calls = 0;
  const cache = createConfigCache<"owner">(
    () =>
      new Promise<FilesConfig>((res) => {
        calls += 1;
        answers.push(res);
      }),
  );
  const a = cache.load("owner", true);
  const b = cache.load("owner", true);
  const c = cache.load("owner", true);
  const d = cache.load("owner", true);
  assert.equal(calls, 1, "one in flight");
  answers[0](cfgOf(5));
  await a;
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls, 2, "the three forced calls share one queued refetch");
  answers[1](cfgOf(4)); // an older rules version answered last
  const [rb, rc, rd] = await Promise.all([b, c, d]);
  assert.equal(rb, rc);
  assert.equal(rc, rd);
  assert.equal(cache.get("owner")?.drive?.version, 5, "version 4 never replaces 5");
});

// ---- #17: duplicate move jobs ----

test("#17: the same move job twice in one tick runs once (taken before the first await)", async () => {
  const once = createOnce<string>();
  let sessions = 0;
  const job = async () => {
    await Promise.resolve();
    sessions += 1;
    return "ok";
  };
  const [x, y] = await Promise.all([once.run("file-1", job), once.run("file-1", job)]);
  assert.equal(sessions, 1);
  assert.equal(x, y);
  assert.ok(!once.has("file-1"), "free again once done");
  await once.run("file-1", job);
  assert.equal(sessions, 2);
  // The store routes move jobs, cut-off uploads and Try again through it.
  const store = src("src/dashboard/chat/driveStore.ts");
  assert.match(store, /return once\.run\(id, async \(\) => \{/);
  assert.match(store, /function runMoveJob\(id: string\): void \{\n {2}if \(once\.has\(id\)\) return;/);
});

// ---- #15: done after the bytes reached Google ----

test("#15: drive/done is retried on a blip and never becomes drive/failed once Google holds the file", async () => {
  const failed: string[] = [];
  let tries = 0;
  const flaky = await runUpload({
    upload: async () => "1AbCdEfGhIjKlMnOp",
    done: async () => {
      tries += 1;
      if (tries < 3) throw Object.assign(new Error("server"), { status: 503 });
      return file({ store: "drive", drive: { state: "ready" } });
    },
    failed: (r) => failed.push(r),
    sleep: noSleep,
  });
  assert.equal(flaky.s, "done");
  assert.equal(tries, 3);
  assert.deepEqual(failed, []);
  const stuck = await runUpload({ upload: async () => "1AbCdEfGhIjKlMnOp", done: async () => Promise.reject(new TypeError("offline")), failed: (r) => failed.push(r), sleep: noSleep, doneTries: 3 });
  assert.deepEqual(stuck, { s: "unsettled", driveId: "1AbCdEfGhIjKlMnOp" }, "left uploading for the reconcile job; Try again repeats only done");
  assert.deepEqual(failed, [], "no drive/failed for a file that is in Drive");
  // Try again with the owed id: no upload, only done.
  let uploaded = 0;
  const again = await runUpload({ upload: async () => ((uploaded += 1), "x"), done: async () => null, failed: (r) => failed.push(r), sleep: noSleep }, "1AbCdEfGhIjKlMnOp");
  assert.deepEqual([again.s, uploaded], ["done", 0]);
  // 409 already_on_drive = done; drive_disconnected = no failed call (the server marked it); a mismatch = failed.
  assert.equal((await finishUpload(async () => Promise.reject(Object.assign(new Error("x"), { status: 409, code: "already_on_drive" })), { sleep: noSleep })).s, "done");
  const disc = await runUpload({ upload: async () => "1AbCdEfGhIjKlMnOp", done: async () => Promise.reject(Object.assign(new Error("x"), { status: 409, code: "drive_disconnected" })), failed: (r) => failed.push(r), sleep: noSleep });
  assert.deepEqual([disc.s, failed.length], ["failed", 0]);
  await runUpload({ upload: async () => "1AbCdEfGhIjKlMnOp", done: async () => Promise.reject(Object.assign(new Error("x"), { status: 400, code: "drive_file_mismatch" })), failed: (r) => failed.push(r), sleep: noSleep });
  assert.deepEqual(failed, ["other"]);
  // The bytes never got there: failed with the engine's reason.
  const net = await runUpload({ upload: async () => Promise.reject(new UploadFailed("network")), done: async () => null, failed: (r) => failed.push(r), sleep: noSleep });
  assert.deepEqual([net, failed.at(-1)], [{ s: "failed", reason: "network" }, "network"]);
  assert.ok(isDefinitive({ status: 400 }) && !isDefinitive({ status: 429 }) && !isDefinitive({ status: 503 }) && !isDefinitive(new TypeError("x")));
});

// ---- #10, #12, #26: the send orchestration ----

interface Call {
  kind: string;
  arg?: unknown;
}

const facts = (e: unknown): ErrorFacts => {
  const o = (e ?? {}) as Record<string, unknown>;
  const status = typeof o.status === "number" ? o.status : 0;
  return { aborted: false, api: status > 0, status, message: String(o.message ?? ""), code: String(o.code ?? ""), reason: String(o.reason ?? ""), fileIdField: !!o.fileIdField, noRoom: false };
};

const item = (over: Partial<SendItem> = {}): SendItem => ({ key: "k1", name: "brief.pdf", size: 1000, mime: "application/pdf", kind: "document", fileId: null, posted: false, ref: null, uploaded: false, clientRef: "cr-1", ...over });

const drive = (over: Partial<DriveConfig> = {}): DriveConfig => ({ connected: true, mode: "drive", version: 1, rules: [], never_drive: ["direct", "private_task"], can_hold: false, ...over });

function harness(over: Partial<SendDeps<string>> = {}) {
  const calls: Call[] = [];
  const patches: Array<{ key: string; change: Record<string, unknown> }> = [];
  const deps: SendDeps<string> = {
    member: true,
    target: { kind: "group", id: 3 },
    drive: drive(),
    caption: "see this",
    patch: (key, change) => patches.push({ key, change }),
    askWhere: async () => (calls.push({ kind: "ask" }), "drive"),
    registerMember: async (it) => (calls.push({ kind: "register", arg: it.key }), { fileId: "F1", upload: { session_url: "https://u/s", chunk_bytes: KB256 } }),
    uploadMember: async (_it, fileId, session) => (calls.push({ kind: "upload", arg: [fileId, session?.session_url ?? null] }), true),
    hold: async () => (calls.push({ kind: "hold" }), "opfs-1"),
    registerOwner: async (_it, _ref, store, via) => (calls.push({ kind: "registerOwner", arg: [store, via] }), { fileId: "O1", upload: via ? { session_url: "https://u/o", chunk_bytes: KB256 } : null }),
    uploadOwner: (_it, fileId) => calls.push({ kind: "uploadOwner", arg: fileId }),
    dropHold: (ref) => calls.push({ kind: "dropHold", arg: ref }),
    kept: (_it, fileId) => calls.push({ kind: "kept", arg: fileId }),
    forget: (fileId) => calls.push({ kind: "forget", arg: fileId }),
    post: async (fileId, caption, last, _name, ref, clientRef) => (calls.push({ kind: "post", arg: [fileId, caption, last, ref, clientRef] }), `line:${fileId}`),
    facts,
    ...over,
  };
  return { deps, calls, patches, kinds: () => calls.map((c) => c.kind) };
}

test("#10: member upload-then-post: register → upload → post, with the tray file's client_ref", async () => {
  const h = harness();
  const out = await runSend([item()], h.deps);
  assert.deepEqual(out, ["line:F1"]);
  assert.deepEqual(h.kinds(), ["register", "upload", "post"]);
  assert.deepEqual(h.calls[2].arg, ["F1", "see this", true, false, "cr-1"]);
  assert.ok(h.patches.some((p) => p.change.fileId === "F1" && p.change.uploaded === false), "the id is kept before the upload");
});

test("#13: a failed member upload keeps its registration; Retry uploads again (resume) without registering again", async () => {
  let ok = false;
  const h = harness({ uploadMember: async (_it, fileId, session) => (h.calls.push({ kind: "upload", arg: [fileId, session?.session_url ?? null] }), ok) });
  const first = await runSend([item()], h.deps);
  assert.equal(first, undefined);
  const failed = h.patches.at(-1)?.change.status as { s: string; message: string; retry: boolean };
  assert.deepEqual([failed.s, failed.message, failed.retry], ["failed", DRIVE_FAILED, true]);
  // The tray now holds fileId F1, uploaded false (what the patches said).
  ok = true;
  h.calls.length = 0;
  const again = await runSend([item({ fileId: "F1", uploaded: false })], h.deps);
  assert.deepEqual(again, ["line:F1"]);
  assert.deepEqual(h.kinds(), ["upload", "post"], "no second register");
  assert.deepEqual(h.calls[0].arg, ["F1", null], "session null = resume the kept one (or ask the server for a new one)");
});

test("#10: ask sheet Cancel sends nothing; a refused file (private 1:1 for a member) never registers", async () => {
  const ask = harness({ member: false, drive: drive({ mode: "ask", can_hold: true }), askWhere: async () => null });
  assert.equal(await runSend([item()], ask.deps), undefined);
  assert.deepEqual(ask.kinds(), [], "nothing held, registered or posted");
  const direct = harness({ target: { kind: "direct", id: 9 } });
  assert.equal(await runSend([item()], direct.deps), undefined);
  assert.deepEqual(direct.kinds(), []);
  const st = direct.patches.at(-1)?.change.status as { s: string; message: string; retry: boolean };
  assert.deepEqual([st.message, st.retry], ["Files in a direct chat are sent from the Zinwe app on your PC.", false]);
});

test("#10: owner store_choice_required asks again and registers with the answer (the file is held once)", async () => {
  let first = true;
  const h = harness({
    member: false,
    drive: drive({ can_hold: true }),
    registerOwner: async (_it, _ref, store, via) => {
      h.calls.push({ kind: "registerOwner", arg: [store, via] });
      if (first) {
        first = false;
        throw Object.assign(new Error("Choose"), { status: 400, code: "store_choice_required" });
      }
      return { fileId: "O1", upload: { session_url: "https://u/o", chunk_bytes: KB256 } };
    },
    askWhere: async () => (h.calls.push({ kind: "ask" }), "pc"),
  });
  const out = await runSend([item()], h.deps);
  assert.deepEqual(out, ["line:O1"]);
  assert.deepEqual(h.kinds(), ["hold", "registerOwner", "ask", "registerOwner", "kept", "uploadOwner", "post"]);
  assert.deepEqual(h.calls[3].arg, ["pc", true]);
  // A cancel at that second ask drops the held copy.
  let again = true;
  const c = harness({
    member: false,
    drive: drive({ can_hold: true }),
    registerOwner: async () => {
      if (again) {
        again = false;
        throw Object.assign(new Error("Choose"), { status: 400, code: "store_choice_required" });
      }
      return { fileId: "x", upload: null };
    },
    askWhere: async () => null,
  });
  assert.equal(await runSend([item()], c.deps), undefined);
  assert.ok(c.kinds().includes("dropHold"));
  assert.ok(!c.kinds().includes("post"));
});

test("#10: wrong_target on the post forgets the registration so Retry registers again; old backend = the v1.7 register", async () => {
  const h = harness({ post: async () => Promise.reject(Object.assign(new Error("went private"), { status: 400, code: "wrong_target" })) });
  assert.equal(await runSend([item()], h.deps), undefined);
  assert.ok(h.calls.some((c) => c.kind === "forget" && c.arg === "F1"));
  assert.ok(h.patches.some((p) => p.change.fileId === null && p.change.uploaded === false));
  const old = harness({ member: false, drive: null });
  assert.deepEqual(await runSend([item()], old.deps), ["line:O1"]);
  assert.deepEqual(old.calls.find((c) => c.kind === "registerOwner")?.arg, [null, false], "no target, no store: v1.7 exactly");
  assert.ok(!old.kinds().includes("uploadOwner"));
});

test("#12: a post whose answer was lost is retried with the SAME client_ref, so the server's dedupe makes one line", async () => {
  const lines = new Map<string, string>();
  let lose = true;
  const h = harness({
    post: async (fileId, _c, _l, _n, _r, clientRef) => {
      // The server takes it (dedupe by client_ref, core C49) …
      if (!lines.has(clientRef)) lines.set(clientRef, `line:${fileId}`);
      // … but the first answer never arrives.
      if (lose) {
        lose = false;
        throw Object.assign(new Error("timeout"), { status: 0, kind: "network" });
      }
      return lines.get(clientRef) as string;
    },
  });
  const it = item({ fileId: "F1", uploaded: true });
  assert.equal(await runSend([it], h.deps), undefined);
  const out = await runSend([it], h.deps);
  assert.deepEqual(out, ["line:F1"]);
  assert.equal(lines.size, 1, "one line, not two");
  assert.match(src("src/member/pages/MemberChatPage.tsx"), /deliver\(chat, caption, clientRef, isRef \? \{ file_ref: fileId \} : \{ file_id: fileId \}\)/);
  assert.ok(!/newClientRef\(\), isRef/.test(src("src/member/pages/MemberChatPage.tsx")));
});

test("#4: the member chat empties its tray, picker and ask sheet when the chat changes", () => {
  const page = src("src/member/pages/MemberChatPage.tsx");
  assert.match(page, /useEffect\(\(\) => \{\n {4}clearAttach\(\);\n {2}\}, \[key, clearAttach\]\);/);
  const a = src("src/dashboard/chat/useAttach.ts");
  assert.match(a, /const clear = useCallback\(\(\) => \{\n {4}generation\.current \+= 1;\n {4}asking\.current\?\.\(null\);/);
  assert.match(a, /setPicker\(null\);/);
});

// ---- #7, #22: own tasks ----

test("#7/#22: own tasks keep owner_can_read only (no visibility = left out), read `due`, and follow next_cursor", async () => {
  const t = (o: Record<string, unknown>) => ({ id: 1, title: "x", note: "", due_at: null, priority: "normal", status: "todo", steps: [], activity: [], created_at: "", updated_at: "", kind: "personal", ...o }) as unknown as TeamTaskJson;
  const rows = ownRows([
    t({ id: 1, visibility: "owner_can_read", created_by_member_id: 4, due: { date: "2026-12-24", time: "16:30" }, due_at: "2030-01-01T00:00:00Z" }),
    t({ id: 2 }),
    t({ id: 3, visibility: "private" }),
    t({ id: 4, visibility: "owner_can_read", deleted: true }),
  ]);
  assert.deepEqual(rows.map((r) => r.id), [1]);
  assert.equal(rows[0].memberId, 4);
  assert.equal(rows[0].dueAt, new Date(2026, 11, 24, 16, 30).getTime(), "`due` wins over due_at");
  assert.deepEqual(dueMs({ due: { date: "2026-12-24", time: null } }), { at: new Date(2026, 11, 24, 23, 59).getTime(), anyTime: true });
  assert.deepEqual(dueMs({ due: null, due_at: "2026-12-24T10:00:00Z" }), { at: null, anyTime: false }, "due null = no due date");
  const pages: Record<string, PageJson> = { "": { results: [t({ id: 1 })], next_cursor: "c2" }, c2: { results: [t({ id: 2 })], next_cursor: "c3" }, c3: { results: [t({ id: 3 })], next_cursor: null } };
  const seen: Array<Record<string, string>> = [];
  const all = await walkPages(async (q) => (seen.push(q), pages[q.cursor ?? ""]), { scope: "personal", status: "all", limit: "300" });
  assert.deepEqual(all.tasks.map((x) => x.id), [1, 2, 3]);
  assert.equal(all.more, false);
  assert.equal(seen[0].scope, "personal");
  const cut = await walkPages(async (q) => pages[q.cursor ?? ""], { scope: "personal" }, Date.now, 2);
  assert.deepEqual([cut.tasks.length, cut.more], [2, true], "cut at the page cap: the list says so");
});

// ---- #25: member task files chip ----

test("#25: member task rows: files on Drive get the Drive badge and say they open anywhere", () => {
  const raw = (attachments: unknown[]) => ({ id: 1, kind: "personal", title: "Banners", status: "todo", created_at: "2026-12-20T10:00:00Z", attachments }) as unknown as TaskJSON;
  const onDrive = toMemberTask(raw([{ id: "a", state: "ok", drive: { state: "ready" }, opens: "anywhere" }, { id: "b", state: "ok", opens: "anywhere" }]), 4);
  assert.deepEqual([onDrive.files, onDrive.filesOnDrive], [2, 2]);
  assert.equal(filesText(onDrive, "Ananya"), "2 files. On Drive, opens anywhere");
  const pc = toMemberTask(raw([{ id: "a", state: "ok", opens: "holder_online" }]), 4);
  assert.equal(filesText(pc, "Ananya"), "1 file. Opens while Ananya’s PC is on");
  const mixed = toMemberTask(raw([{ id: "a", state: "ok", drive: { state: "ready" } }, { id: "b", state: "ok" }, { id: "c", state: "stopped", drive: { state: "ready" } }]), 4);
  assert.deepEqual([mixed.files, mixed.filesOnDrive], [2, 1], "a stopped file counts for neither");
  assert.equal(filesText(mixed, "Ananya"), "2 files. Files with the Drive badge open anywhere");
  assert.match(src("src/member/parts.tsx"), /task\.filesOnDrive > 0 \? \(\n\s+<span className="tf-drive mb-task__drive">/);
});

// ---- #6, #24: L83 (1) ----

test("#6: L83 (1): every toast that carries an Undo stays 3 s; without one, its own time", () => {
  assert.equal(UNDO_TOAST_MS, 3000);
  assert.equal(TOAST_UNDO_MS, UNDO_TOAST_MS);
  assert.equal(DAY_UNDO_MS, UNDO_TOAST_MS);
  assert.equal(toastMs(true, 8000), 3000);
  assert.equal(toastMs(false, 8000), 8000);
  // Each screen with an Undo toast reads the one rule.
  assert.match(src("src/dashboard/ui/States.tsx"), /const ms = onUndo \? UNDO_TOAST_MS : \(given \?\? 4000\);/, "ZToast (Remote 'marked as fine · Undo')");
  assert.match(src("src/dashboard/overview/NeedsCard.tsx"), /toastMs\(!!last\.undo, last\.ms \?\? 8000\)/, "Home Needs you 'Marked … as fine · Undo'");
  assert.match(src("src/dashboard/components/NotificationBar.tsx"), /setTimeout\(\(\) => setJustHidden\(null\), UNDO_TOAST_MS\)/, "the bar's Hidden · Undo note");
  assert.match(src("src/dashboard/components/SupportWidget.tsx"), /toastMs\(toast\.undo, 6000\)/, "Support button hidden · Undo");
  // No other screen keeps a literal 6 s / 8 s timer for an Undo toast.
  for (const f of ["src/dashboard/components/NotificationBar.tsx", "src/dashboard/overview/NeedsCard.tsx"]) assert.ok(!/setTimeout\([^)]*\b(6000|8000)\)/.test(src(f)), f);
});

// ---- #8 ----

test("#8: the composer comment matches: a bare / offers /drive in the menu", () => {
  assert.match(src("src/dashboard/chat/ChatComposer.tsx"), /`\/drive lumen` opens the Drive picker with that search; `\/` or `\/dr` offers it in the menu\./);
});

// ---- found in the wave 15 browser run: an off "From this computer" row ----

test("menu: when From this computer is off, its row drops the 'Goes to Google Drive' hint (the note says why)", () => {
  assert.match(src("src/dashboard/chat/ChatFiles.tsx"), /\{attach\.localOn \? <small>\{attach\.localHint \?\? MENU_COPY\.taskComputerHint\}<\/small> : null\}/);
});
