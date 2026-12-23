/**
 * Wave 18 fixer for lane web-mchat (L86 review findings 1–12): safe inline types (a sender's `mime` never decides
 * what runs in this origin), the holder probe state, the task file dot while waiting, the member list's "You:" and
 * "typing…" (`by_kind` "you"), the board's Reconnecting words, and the live fallback when `/live/` is blocked behind a
 * working ticket (socket refused, poll 404 or the SPA's HTML).
 * Run: npm test (node --test).
 */
import "./support/register.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
const { SAFE_INLINE_TYPES, safeInlineBlob, safeInlineType } = await import("../src/lib/api/chatFiles.ts");
const { dlBusy, dlView } = await import("../src/lib/chatFileModel.ts");
const { fileDotOff } = await import("../src/dashboard/tasks2/taskFileModel.ts");
const { convPreview } = await import("../src/member/model.ts");
const { CHAT_COPY } = await import("../src/member/liveRules.ts");
const { showReconnecting } = await import("../src/dashboard/live/topics.ts");
const { LiveClient } = await import("../src/lib/live/client.ts");
const { FakeLiveServer, settle } = await import("../src/lib/live/fakeServer.ts");

// ---- findings 1 / 6: the sender's declared mime never becomes the type of something shown in this origin ----

test("safeInlineType: only the relay's inline list (images, video, PDF); HTML, SVG, XML, script and junk → octet-stream", () => {
  for (const t of ["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/avif", "video/mp4", "video/webm", "video/quicktime", "application/pdf"]) {
    assert.equal(safeInlineType(t), t);
    assert.ok(SAFE_INLINE_TYPES.has(t));
  }
  assert.equal(safeInlineType("IMAGE/PNG; charset=binary"), "image/png", "case and parameters do not matter");
  for (const bad of ["text/html", "TEXT/HTML; charset=utf-8", "image/svg+xml", "application/xhtml+xml", "text/xml", "application/xml", "text/javascript", "application/javascript", "text/plain", "", null, undefined, "image/png text/html"]) {
    assert.equal(safeInlineType(bad), "application/octet-stream", String(bad));
  }
});

test("safeInlineBlob: a blob typed text/html (a member's 'a.png' declared as HTML) is re-typed; a safe one is kept as is", async () => {
  const evil = new Blob(["<script>localStorage.getItem('zinwe.token')</script>"], { type: "text/html" });
  const safe = safeInlineBlob(evil);
  assert.equal(safe.type, "application/octet-stream");
  assert.equal(await safe.text(), await evil.text(), "same bytes");
  const svg = safeInlineBlob(new Blob(["<svg onload='x()'/>"], { type: "image/svg+xml" }));
  assert.equal(svg.type, "application/octet-stream");
  const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
  assert.equal(safeInlineBlob(png), png, "no copy when the type is already safe");
});

// ---- findings 3 / 8: the probe state (no in-page buffering; ✕ stops it) ----

test("dlView probing: Open / Download off, spinner on, ✕ offered; dlBusy covers checking, probing and saving", () => {
  const v = dlView({ s: "probing" }, "Asha");
  assert.equal(v.disabled, true);
  assert.equal(v.ring, "spin");
  assert.equal(v.cancel, true);
  assert.equal(v.note, null);
  assert.equal(dlView({ s: "checking" }, "Asha").cancel, false, "the ticket call itself is short: no ✕");
  for (const s of ["checking", "probing"] as const) assert.equal(dlBusy({ s }), true);
  assert.equal(dlBusy({ s: "saving", progress: 0.4 }), true);
  for (const s of ["idle", "confirm", "waiting", "gone"] as const) assert.equal(dlBusy({ s }), false);
  assert.equal(dlBusy({ s: "error", message: "x" }), false);
});

// ---- finding 11: the dot never stays green next to "Waiting for …" ----

test("fileDotOff: grey when the holder is off, the file is not shared, or the row is waiting; green only when none", () => {
  assert.equal(fileDotOff(false, true, false), false);
  assert.equal(fileDotOff(false, true, true), true, "waiting (L-2) turns the dot off");
  assert.equal(fileDotOff(true, true, false), true);
  assert.equal(fileDotOff(false, false, false), true);
});

// ---- findings 4 / 9: the member's chat list and Home card ----

test("convPreview: 'You:' for my own line (by_kind you, any chat); a teammate's first name in a group; bare text in a private chat", () => {
  assert.deepEqual(convPreview({ kind: "group", last: { text: "Hero is cut", by: "Asha Iyer", by_kind: "you", at: null } }), { text: "You: Hero is cut", typing: false });
  assert.deepEqual(convPreview({ kind: "direct", last: { text: "Meet you downstairs.", by: "Priya", by_kind: "you", at: null } }), { text: "You: Meet you downstairs.", typing: false });
  assert.deepEqual(convPreview({ kind: "group", last: { text: "Options in Figma", by: "Fatima Sheikh", by_kind: "member", at: null } }), { text: "Fatima: Options in Figma", typing: false });
  assert.deepEqual(convPreview({ kind: "group", last: { text: "Lunch at 1", by: "Ananya Rao", by_kind: "owner", at: null } }), { text: "Ananya: Lunch at 1", typing: false });
  assert.deepEqual(convPreview({ kind: "group", last: { text: "Fatima joined", by: "", by_kind: "system", at: null } }), { text: "Fatima joined", typing: false });
  assert.deepEqual(convPreview({ kind: "direct", last: { text: "Lunch at 1?", by: "Karan", by_kind: "member", at: null } }), { text: "Lunch at 1?", typing: false });
  assert.deepEqual(convPreview({ kind: "group", last: null }), { text: "", typing: false });
});

test("convPreview without by_kind (an older backend): today's rule, a group line keeps its writer's first name", () => {
  assert.equal(convPreview({ kind: "group", last: { text: "Hero is cut", by: "Asha Iyer", at: null } }).text, "Asha: Hero is cut");
  assert.equal(convPreview({ kind: "direct", last: { text: "ok", by: "Asha", at: null } }).text, "ok");
});

test("convPreview while someone types in that chat: 'typing…' (board MemberChat), whatever the last line was", () => {
  assert.deepEqual(convPreview({ kind: "group", last: { text: "x", by: "A", by_kind: "you", at: null } }, true), { text: "typing…", typing: true });
  assert.deepEqual(convPreview({ kind: "direct", last: null }, true), { text: "typing…", typing: true });
});

// ---- finding 10: the board's Reconnecting words ----

test("Reconnecting line: the board's bold word and sentence exactly (no 'You can keep chatting.')", () => {
  assert.equal(CHAT_COPY.reconnectingHead, "Reconnecting…");
  assert.equal(CHAT_COPY.reconnectingBody, "New messages show as soon as the connection is back.");
  assert.ok(!Object.values(CHAT_COPY).some((v) => /keep chatting/.test(v)));
});

// ---- finding 12: ticket works, /live/ is blocked (socket refused, poll 404 or the SPA's index.html) ----

for (const [name, answer] of [
  ["poll 404", { ok: false, status: 404, body: { detail: "Not found." } }],
  ["poll HTML (SPA fallback)", { ok: true, body: undefined }],
] as const) {
  test(`live blocked behind a good ticket (${name}): polls keep today's rate, no Reconnecting bar, tickets back off to ≤ 1 per 30 s`, async () => {
    const server = new FakeLiveServer({ subject: "m5" });
    server.failNextSockets = 1_000; // every socket open is refused (nginx without the /live/ location)
    for (let i = 0; i < 1_000; i++) server.pollQueue.push(answer as never);
    const client = new LiveClient(server.deps(), { app: "web", version: "1.7.0" });
    let everSynced = false;
    let stretched = false;
    let barShown = false;
    const notes: string[] = [];
    client.on((n) => notes.push(n.kind));
    client.onStatus((s) => {
      if (s.phase === "synced") everSynced = true;
      if (s.stretchPolls) stretched = true;
      if (showReconnecting(s, everSynced)) barShown = true;
    });
    client.start();
    await settle(60);
    const ticketsAt: number[] = [];
    let last = server.ticketCalls;
    for (let t = 0; t < 12 * 60_000; t += 1_000) {
      server.clock.advance(1_000);
      await settle(20);
      if (server.ticketCalls !== last) {
        for (let k = last; k < server.ticketCalls; k++) ticketsAt.push(t);
        last = server.ticketCalls;
      }
    }
    assert.equal(stretched, false, "REST polls never stretch: they stay at today's 15 s / 30 s");
    assert.equal(client.status.stretchPolls, false);
    assert.equal(client.status.transport, "rest");
    assert.equal(barShown, false, "no Reconnecting… bar before a first sync");
    assert.ok(!notes.includes("synced"), "never synced");
    assert.ok(!notes.includes("signed_out"), "a blocked /live/ never signs the member out");
    // After the first minute the ladder is at its 30 s cap: at most about one ticket per 30 s (the 10-min socket re-ask may add one).
    const late = ticketsAt.filter((t) => t >= 2 * 60_000);
    const minutes = (12 * 60_000 - 2 * 60_000) / 60_000;
    assert.ok(late.length <= minutes * 2 + 2, `tickets in the last ${minutes} min: ${late.length}`);
    assert.ok(late.length >= minutes, "it keeps trying (so live comes back once nginx is fixed)");
    client.stop();
  });
}
