/**
 * Wave 7 fixer, lane portal-f7f9 (TASK-06 / HOME-01 / BE-03 / CHAT-04): the review findings, as node tests.
 * Token separation (core §4.2), mid-session gates (core §4.5 consent, §6 update), Clarity / noindex on /member,
 * D1 "Undo m:ss", the notice step's words and focus, chat lines (no "Edited" on owner lines, captions only, the
 * stale-thread guard, the outbox), voice notes (mic off for email-only, mic in use, the member's own note).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// ---- A browser-ish world for the member client: localStorage + fetch, set BEFORE the modules load ----
const store = new Map<string, string>();
const g = globalThis as unknown as Record<string, unknown>;
g.window = {
  localStorage: {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  },
  addEventListener: () => undefined,
};
store.set("zinwe.token", "owner_tok"); // the owner is signed in in this browser too
store.set("zinwe.member.token", "zm_one");

interface Sent {
  url: string;
  init: RequestInit;
}
const sent: Sent[] = [];
let answer: () => Response = () => new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
g.fetch = async (url: string, init: RequestInit) => {
  sent.push({ url, init });
  return answer();
};
const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const session = await import("../src/lib/memberSession.ts");
const core = await import("../src/lib/api/memberCore.ts");
const T = { base: "https://api.test", appHeader: "web/1.7.0" };
const headersOf = (s: Sent) => s.init.headers as Record<string, string>;

test("token separation: Member scheme, own key, no cookie, the app header (core §4.2, §6)", async () => {
  sent.length = 0;
  answer = json(200, { ok: true });
  assert.equal(session.MEMBER_TOKEN_KEY, "zinwe.member.token");
  assert.equal(session.getMemberToken(), "zm_one");
  await core.memberCall(T, "/api/member/me/");
  const h = headersOf(sent[0]);
  assert.equal(h.Authorization, "Member zm_one");
  assert.equal(h["X-Zinwe-App"], "web/1.7.0");
  assert.equal(sent[0].init.credentials, "omit");
  assert.ok(!Object.values(h).some((v) => v.includes("owner_tok")), "the owner's token is never sent");
});

test("token separation: anonymous sign-in steps send no Authorization", async () => {
  sent.length = 0;
  await core.memberCall(T, "/api/member/auth/code/", { method: "POST", body: { email: "a@b.co" }, anonymous: true });
  assert.equal(headersOf(sent[0]).Authorization, undefined);
  assert.equal(headersOf(sent[0])["Content-Type"], "application/json");
});

test("token separation: a 401 clears only the member token; zinwe.token stays", async () => {
  answer = json(401, { code: "session_revoked", detail: "You were signed out." });
  await assert.rejects(core.memberCall(T, "/api/tasks/"), (e: unknown) => e instanceof core.MemberApiError && e.code === "session_revoked" && e.kind === "unauthorized");
  assert.equal(store.get("zinwe.member.token"), undefined);
  assert.equal(session.getMemberToken(), null);
  assert.equal(store.get("zinwe.token"), "owner_tok");
  // Signed out: no call goes out at all.
  sent.length = 0;
  await assert.rejects(core.memberCall(T, "/api/tasks/"), (e: unknown) => e instanceof core.MemberApiError && e.code === "signed_out");
  assert.equal(sent.length, 0);
  session.setMemberToken("zm_two");
  assert.equal(store.get("zinwe.member.token"), "zm_two");
  assert.equal(store.get("zinwe.token"), "owner_tok");
});

test("token separation: a 401 for an old token doesn't drop a newer one (another tab signed in meanwhile)", async () => {
  session.setMemberToken("zm_old");
  answer = () => {
    session.setMemberToken("zm_new");
    return json(401, { code: "session_expired" })();
  };
  await assert.rejects(core.memberCall(T, "/api/member/me/"));
  assert.equal(session.getMemberToken(), "zm_new");
});

test("token separation: the owner's client and session never touch the member token (source check)", () => {
  const http = readFileSync(new URL("../src/lib/api/http.ts", import.meta.url), "utf8");
  const owner = readFileSync(new URL("../src/lib/session.ts", import.meta.url), "utf8");
  const index = readFileSync(new URL("../src/lib/api/index.ts", import.meta.url), "utf8");
  const memberCore = readFileSync(new URL("../src/lib/api/memberCore.ts", import.meta.url), "utf8");
  for (const src of [http, owner, index]) {
    assert.ok(!/memberSession|zinwe\.member\.token|Member \$\{/.test(src));
  }
  assert.ok(!/from "\.\.\/session/.test(memberCore), "the member client never imports the owner's session");
  const code = memberCore.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/["']zinwe\.token["']|localStorage/.test(code), "the member client core never reads storage itself");
});

test("mid-session gates: 403 consent_required and 426 update_required reach the frame (core §4.5, §6)", async () => {
  session.setMemberToken("zm_three");
  const seen: string[] = [];
  const stop = core.subscribeMemberGate((gate) => seen.push(gate));
  answer = json(403, { code: "consent_required", detail: "Read it and accept it to keep going." });
  await assert.rejects(core.memberCall(T, "/api/tasks/"), (e: unknown) => e instanceof core.MemberApiError && e.code === "consent_required" && e.status === 403);
  answer = json(426, { code: "update_required", detail: "Update Zinwe to keep going.", min_version: "1.7.2" });
  await assert.rejects(core.memberCall(T, "/api/member/chat/"), (e: unknown) => e instanceof core.MemberApiError && e.code === "update_required" && e.message === core.UPDATE_COPY);
  // A plain 403 (plan feature, not allowed) is not a gate.
  answer = json(403, { code: "plan_feature", detail: "Not on this plan." });
  await assert.rejects(core.memberCall(T, "/api/member/chat/"));
  stop();
  assert.deepEqual(seen, ["consent_required", "update_required"]);
  assert.equal(session.getMemberToken(), "zm_three", "a gate never signs the member out");
});

test("the web version header (BE-07): web/<version>, the constant when the build sets none", async () => {
  const v = await import("../src/lib/appVersion.ts");
  assert.equal(v.webAppHeader("1.7.3"), "web/1.7.3");
  assert.equal(v.webAppHeader("  "), `web/${v.WEB_VERSION}`);
  assert.match(v.WEB_VERSION, /^\d+\.\d+\.\d+$/);
});

// ---- Privacy: /member is out of search and Clarity ----

test("finding 11: /member, /member/chat and /member/sign-in are private (noindex, no Clarity)", async () => {
  const seo = await import("../src/content/seo.ts");
  for (const p of ["/member", "/member/chat", "/member/tasks", "/member/sign-in"]) assert.equal(seo.isNoindex(p), true, p);
  assert.equal(seo.isNoindex("/members-area"), false);
  assert.equal(seo.isNoindex("/plans"), false);

  const appended: string[] = [];
  const calls: unknown[][] = [];
  (g.window as Record<string, unknown>).location = { hostname: "zinwe.io" };
  g.document = { createElement: () => ({}), head: { appendChild: (el: { src?: string }) => appended.push(el.src ?? "") }, cookie: "" };
  const clarity = await import("../src/lib/clarity.ts");
  clarity.clarityRoute("/member/sign-in");
  clarity.clarityRoute("/member/chat");
  assert.equal(appended.length, 0, "never loaded on the member web");
  clarity.clarityRoute("/plans");
  assert.equal(appended.length, 1);
  const w = g.window as { clarity?: ((...a: unknown[]) => void) & { q?: unknown[][] } };
  const real = w.clarity!;
  w.clarity = (...a: unknown[]) => {
    calls.push(a);
    real(...a);
  };
  clarity.clarityRoute("/member/chat");
  assert.deepEqual(calls.at(-1), ["pause"]);
  const layout = readFileSync(new URL("../src/member/MemberLayout.tsx", import.meta.url), "utf8");
  assert.ok((layout.match(/data-clarity-mask="true"/g) ?? []).length >= 2, "the frame and the notice step are masked");
});

test("finding 12: the member notice page exists (site lane LG7, needed before the gate goes live)", { todo: "content/legal.ts has no member-notice slug yet (v2.0 LG7, lawyer review)" }, async () => {
  const legal = readFileSync(new URL("../src/content/legal.ts", import.meta.url), "utf8");
  assert.ok(legal.includes('slug: "member-notice"'), "no member-notice page in content/legal.ts");
});

// ---- D1 Undo on the member web ----

const model = await import("../src/member/model.ts");
const task = (o: Record<string, unknown> = {}) =>
  ({ id: 9, rev: 2, kind: "personal", title: "Book the dentist", status: "done", created_at: "2026-12-01T09:00:00Z", my_undo: { activity_id: 44, action: "done", until: "2099-01-01T00:00:00Z", seconds_left: 252 }, ...o }) as never;

test("D1: Undo counts down from seconds_left as received (REST), not from `until`", () => {
  const t = model.toMemberTask(task(), 7, 1_000_000);
  assert.deepEqual(t.undo, { activityId: 44, secondsLeft: 252, deadline: 1_252_000 });
  assert.equal(model.undoLeft(t, 1_000_000), 252);
  assert.equal(model.undoLeft(t, 1_250_500), 2);
  assert.equal(model.undoLeft(t, 1_252_000), 0);
  assert.equal(model.undoLeft(model.toMemberTask(task({ my_undo: null }), 7, 0), 0), 0);
  assert.equal(model.undoText(252), "Undo 4:12");
  assert.equal(model.undoText(5), "Undo 0:05");
  assert.equal(model.undoText(0), "");
});

test("D1: the Done · Undo toast stays 3 s; Help no longer promises something the screen lacks", () => {
  assert.equal(model.TOAST_UNDO_MS, 3000);
  assert.equal(model.TOAST_MS, 4000);
  const topic = model.HELP_TOPICS.find((h) => h.q.startsWith("Mark a task done"));
  assert.match(topic!.a, /3 seconds/);
  assert.match(topic!.a, /5 minutes/);
  const parts = readFileSync(new URL("../src/member/parts.tsx", import.meta.url), "utf8");
  assert.ok(parts.includes("TOAST_UNDO_MS") && !/8000/.test(parts));
});

// ---- The notice step (core §4.5, LEGAL-06) ----

test("findings 13/16: first time 'Before you start', after a notice change 'We updated our terms'", () => {
  const first = model.consentCopy(model.normaliseConsent({ version: null, current_version: "2026-10-22", needs_acceptance: true }), "Kitecrest", "Ananya");
  assert.equal(first.title, "Before you start");
  assert.match(first.body, /^Kitecrest uses Zinwe\./);
  assert.match(first.body, /Ananya/);
  const again = model.consentCopy(model.normaliseConsent({ version: "2026-10-22", current_version: "2027-01-10", needs_acceptance: true }), "Kitecrest", "");
  assert.equal(again.title, "We updated our terms");
  assert.match(again.body, /your company owner/);
  assert.equal(again.accept, "I agree");
  assert.equal(again.decline, "Not now (sign out)");
});

test("finding 21: focus stays in the notice card", () => {
  // 3 controls: link, Not now, I agree. -1 = the heading, -2 = outside the card.
  assert.equal(model.trapFocus(2, 3, false), 0);
  assert.equal(model.trapFocus(0, 3, true), 2);
  assert.equal(model.trapFocus(-1, 3, true), 2);
  assert.equal(model.trapFocus(-2, 3, false), 0);
  assert.equal(model.trapFocus(0, 3, false), null);
  assert.equal(model.trapFocus(1, 3, true), null);
  assert.equal(model.trapFocus(-1, 3, false), null);
  assert.equal(model.trapFocus(0, 0, false), null);
});

test("finding 17: what was loaded for another token counts as loading", () => {
  const ready = { s: "ready", token: "zm_a" };
  assert.equal(model.forToken(ready, "zm_a"), ready);
  assert.equal(model.forToken(ready, "zm_b"), null);
  assert.equal(model.forToken(ready, null), null);
});

// ---- Chat lines ----

const lines = await import("../src/member/chatLines.ts");
const file = (o: Record<string, unknown> = {}) => ({ id: "f1", name: "Quote-Lumen.pdf", size: 2_200_000, mime: "application/pdf", kind: "document", available: true, state: "ok", ...o });
const admin = (o: Record<string, unknown> = {}) => ({ id: 3, sender: "owner", title: "", body: "Hi", created_at: "2026-12-01T09:00:00Z", read_by_owner: true, read_by_member: true, edited_at: null, ...o }) as never;

test("finding 4: owner chat lines never say Edited (edited_at only orders copies, L10)", () => {
  assert.equal(lines.fromAdmin(admin({ edited_at: "2026-12-01T10:00:00Z", kind: "task", task: { id: 1, title: "Cut the hero", status: "open" } }), "Ananya").edited, false);
  const team = lines.fromLine({ id: 5, by: { kind: "member", member_id: 2, name: "Fatima Sheikh" }, body: "ok", at: "2026-12-01T09:00:00Z", edited: true }, 7);
  assert.equal(team.edited, true);
});

test("finding 8: a file line shows its caption only, never the fallback text", () => {
  const f = file();
  assert.equal(lines.fromAdmin(admin({ title: "📎 Quote-Lumen.pdf", body: "", file: f }), "Ananya").text, "");
  assert.equal(lines.fromAdmin(admin({ title: "Here is the quote", body: "Here is the quote", file: f }), "Ananya").text, "Here is the quote");
  const by = { kind: "member" as const, member_id: 2, name: "Fatima Sheikh" };
  assert.equal(lines.fromLine({ id: 6, by, body: "📎 Quote-Lumen.pdf (2.1 MB)\nFor Friday", at: "", file: f }, 7).text, "For Friday");
  assert.equal(lines.fromLine({ id: 7, by, body: "📎 Quote-Lumen.pdf (2.1 MB)", at: "", file: f }, 7).text, "");
  assert.equal(lines.fromLine({ id: 8, by, body: "Voice note · 0:14", at: "", file: file({ name: "Voice note.webm", kind: "audio", mime: "audio/webm", duration_s: 14 }) }, 7).text, "");
  // No file: the text stays, even if it starts with a paperclip.
  assert.equal(lines.fromLine({ id: 9, by, body: "📎 not a file", at: "" }, 7).text, "📎 not a file");
});

test("finding 14: a thread answer is used only for the newest request of the chat on screen", () => {
  assert.equal(lines.chatKey("owner", null), "owner");
  assert.equal(lines.chatKey("12", 12), "c:12");
  assert.equal(lines.chatKey("12", undefined), "");
  const req = { seq: 4, key: "c:12" };
  assert.equal(lines.stillWanted(req, { seq: 4, key: "c:12" }), true);
  assert.equal(lines.stillWanted(req, { seq: 4, key: "c:13" }), false, "switched to another chat");
  assert.equal(lines.stillWanted(req, { seq: 5, key: "c:12" }), false, "a newer poll started");
  assert.equal(lines.stillWanted({ seq: 1, key: "" }, { seq: 1, key: "" }), false);
});

test("finding 20: a line sent offline waits with one client_ref, and leaves when it went out", () => {
  const a = lines.newClientRef();
  const b = lines.newClientRef();
  assert.notEqual(a, b);
  assert.ok(a.length >= 16);
  assert.equal(lines.isOfflineFailure({ kind: "network" }), true);
  assert.equal(lines.isOfflineFailure({ kind: "forbidden" }), false);
  assert.equal(lines.isOfflineFailure(null), false);
  let box = lines.queueLine([], { ref: a, chat: "owner", body: "On my way", at: "" });
  box = lines.queueLine(box, { ref: a, chat: "owner", body: "On my way", at: "" });
  box = lines.queueLine(box, { ref: b, chat: "c:3", body: "Hi team", at: "" });
  assert.equal(box.length, 2, "one entry per client_ref");
  assert.deepEqual(lines.waitingIn(box, "owner").map((p) => p.ref), [a]);
  assert.deepEqual(lines.sentLine(box, a).map((p) => p.ref), [b]);
  assert.equal(lines.WAITING.label, "Waiting to send");
  assert.equal(lines.WAITING.tip, "Goes out when you are back online");
});

// ---- Voice notes ----

const voice = await import("../src/lib/voiceNote.ts");

test("finding 3: no mic for 'Email only' to a person (a note goes to their PC), groups unaffected", () => {
  const base = { canAttach: true, text: "", hasFile: false, pending: false, group: false, delivery: "chat" };
  assert.equal(voice.voiceMicOn(base), true);
  assert.equal(voice.voiceMicOn({ ...base, delivery: "chat_email" }), true);
  assert.equal(voice.voiceMicOn({ ...base, delivery: "email" }), false);
  assert.equal(voice.voiceMicOn({ ...base, delivery: "email", group: true }), true);
  assert.equal(voice.voiceMicOn({ ...base, text: "hi" }), false);
  assert.equal(voice.voiceMicOn({ ...base, hasFile: true }), false);
  assert.equal(voice.voiceMicOn({ ...base, pending: true }), false);
  assert.equal(voice.voiceMicOn({ ...base, canAttach: false }), false);
});

test("finding 18: a mic held by another app says so (not 'allow it')", () => {
  assert.equal(voice.micErrorText("NotReadableError"), voice.VOICE_COPY.micBusy);
  assert.equal(voice.micErrorText("TrackStartError"), voice.VOICE_COPY.micBusy);
  assert.equal(voice.micErrorText("AbortError"), voice.VOICE_COPY.micBusy);
  assert.equal(voice.micErrorText("NotAllowedError"), voice.VOICE_COPY.noMic);
  assert.equal(voice.VOICE_COPY.micBusy, "Your microphone is in use by another app. Close it, then try again.");
});

test("finding 5: a member's own note on the member web names their PC or phone, not 'another browser'", () => {
  assert.match(voice.VOICE_COPY.memberOwnOffline, /PC or phone/);
  assert.ok(!/browser/.test(voice.VOICE_COPY.memberOwnOffline));
  const page = readFileSync(new URL("../src/member/pages/MemberChatPage.tsx", import.meta.url), "utf8");
  assert.ok(page.includes("ownOffline={VOICE_COPY.memberOwnOffline}"));
});

test("finding 6: the docked chat windows' composer (TaggedComposer) records voice notes too", () => {
  const src = readFileSync(new URL("../src/dashboard/components/TaggedComposer.tsx", import.meta.url), "utf8");
  assert.ok(src.includes("useVoiceNote(") && src.includes("registerVoiceNote(") && src.includes("voiceMicOn("));
  assert.ok(src.includes("{voice.mic}"));
});

test("finding 10: a mic that opens after the composer went away is stopped at once", () => {
  const src = readFileSync(new URL("../src/dashboard/chat/useVoiceRecorder.ts", import.meta.url), "utf8");
  assert.match(src, /if \(disposed\.current\) \{\s*\/\/[^\n]*\n\s*s\.getTracks\(\)\.forEach\(\(t\) => t\.stop\(\)\);\s*return false;/);
});
