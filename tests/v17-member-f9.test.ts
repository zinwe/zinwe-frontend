/** TASK-06 / HOME-01 / BE-03 (F9): member web rules — sign-in answers, the task list, the add sheet, Help, chat counts. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MEMBER_NOTICE_VERSION,
  adminUnread,
  askTip,
  chatList,
  chatTime,
  chatUnread,
  checkState,
  companyName,
  consentVersion,
  countdown,
  dateLine,
  deviceName,
  dueFor,
  dueText,
  dueTodayCount,
  filterCounts,
  filterTasks,
  greeting,
  homeSub,
  homeTasks,
  initials,
  issueBody,
  mergeTasks,
  needsConsent,
  normaliseConsent,
  offView,
  parseVerify,
  personalTaskBody,
  refusalView,
  searchHelp,
  seenWord,
  sentText,
  sortTasks,
  statePill,
  taskSub,
  tasksSub,
  tickAction,
  toMemberTask,
  validEmail,
  whenText,
  type AdminMessageJSON,
  type ConversationJSON,
  type TaskJSON,
} from "../src/member/model.ts";

const NOW = new Date(2026, 10, 7, 15, 0); // Sat 7 Nov 2026, 3 PM
const ME = 7;

const consent = { version: "2026-10-22", accepted_at: "2026-11-01T10:00:00Z", current_version: "2026-10-22", needs_acceptance: false, notice_url: "/legal/member-notice" };
const signed = {
  token: "zm_abc",
  session: { id: "s1", app: "zinwe", platform: "web", device_name: "Chrome on Windows", app_version: "web", signed_in_at: null, last_used_at: null },
  member: { id: ME, name: "Priya Shah", email: "priya@kite.test", role: "member" },
  company: { name: "Kitecrest", owner_first_name: "Ananya" },
  consent,
};

test("verify answer: signed in, which team (company string or {name}), or broken", () => {
  const a = parseVerify(signed);
  assert.equal(a.kind, "signed");
  if (a.kind === "signed") {
    assert.equal(a.data.token, "zm_abc");
    assert.equal(a.data.company.name, "Kitecrest");
    assert.equal(a.data.company.owner_first_name, "Ananya");
    assert.equal(needsConsent(a.data.consent), false);
  }
  const b = parseVerify({
    choose: [
      { member_id: 7, company: "Kitecrest", owner_first_name: "Ananya" },
      { member_id: 9, company: { name: "Blue Fern" }, owner_first_name: "Ravi" },
      { member_id: "x", company: "bad" },
    ],
    pick_token: "pk",
    expires_in: 300,
  });
  assert.equal(b.kind, "choose");
  if (b.kind === "choose") {
    assert.deepEqual(
      b.teams.map((t) => [t.memberId, t.company, t.ownerFirst]),
      [
        [7, "Kitecrest", "Ananya"],
        [9, "Blue Fern", "Ravi"],
      ],
    );
    assert.equal(b.pickToken, "pk");
  }
  assert.equal(parseVerify({ choose: [], pick_token: "pk" }).kind, "bad");
  assert.equal(parseVerify(null).kind, "bad");
  assert.equal(parseVerify({ token: "" }).kind, "bad");
  assert.equal(companyName({}), "Your company");
  assert.equal(companyName("  "), "Your company");
});

test("consent step (L49): shows when the server says so, sends the server's version", () => {
  const c = normaliseConsent({ needs_acceptance: true, current_version: "2026-12-01" });
  assert.equal(needsConsent(c), true);
  assert.equal(consentVersion(c), "2026-12-01");
  assert.equal(c.notice_url, "/legal/member-notice");
  assert.equal(consentVersion(normaliseConsent({ needs_acceptance: true })), MEMBER_NOTICE_VERSION);
  assert.equal(MEMBER_NOTICE_VERSION, "2026-10-22");
  assert.equal(needsConsent(null), false);
});

test("sign-in refusals map to the right screen and words", () => {
  assert.deepEqual(refusalView("invalid_code", "x"), { screen: "code", text: "That code is not right. Check the email and try again." });
  assert.equal(refusalView("pick_expired", "").screen, "email");
  assert.equal(refusalView("app_access_off", "Ananya turned off the Zinwe app for you.").screen, "off");
  assert.equal(refusalView("member_inactive", "").screen, "off");
  assert.equal(refusalView("plan_no_app", "").screen, "off");
  const off = offView("app_access_off", "", "Kitecrest", "Ananya");
  assert.equal(off.title, "The web app is off for you");
  assert.equal(off.body, "Kitecrest has switched off the phone and web app for your account. Zinwe on your PC works as before.");
  assert.equal(off.ask, "To get it back, ask Ananya.");
  assert.equal(offView("member_inactive", "", "", "").ask, "");
  assert.equal(validEmail("priya@kite.test"), true);
  assert.equal(validEmail("priya@kite"), false);
  assert.equal(countdown(60), "1:00");
  assert.equal(countdown(41.2), "0:42");
  assert.equal(countdown(-1), "0:00");
});

test("device name for the session list", () => {
  assert.equal(deviceName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"), "Chrome on Windows");
  assert.equal(deviceName("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0"), "Edge on Windows");
  assert.equal(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605 Version/18.0 Mobile Safari/604.1"), "Safari on iOS");
  assert.equal(deviceName("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0"), "Firefox on Linux");
  assert.equal(deviceName(""), "Browser");
});

test("greeting and the Home line", () => {
  assert.equal(greeting(9), "Good morning");
  assert.equal(greeting(15), "Good afternoon");
  assert.equal(greeting(19), "Good evening");
  assert.equal(dateLine(NOW), "Saturday 7 Nov");
  assert.equal(homeSub(NOW, 2, 3), "Saturday 7 Nov · 2 tasks due today · 3 unread messages");
  assert.equal(homeSub(NOW, 1, 1), "Saturday 7 Nov · 1 task due today · 1 unread message");
  assert.equal(homeSub(NOW, 0, 0), "Saturday 7 Nov · Nothing due today · no unread messages");
  assert.equal(initials("Priya Shah"), "PS");
  assert.equal(initials("Ananya"), "A");
  assert.equal(initials(" "), "?");
});

const T = (over: Partial<TaskJSON>): TaskJSON => ({ id: 1, rev: 1, title: "T", status: "open", created_at: "2026-11-05T10:00:00Z", ...over });
const person = (over: Record<string, unknown> = {}) => ({ member_id: ME, name: "Priya Shah", state: "open", steps_total: 3, steps_done: 2, done_at: null, ...over });

test("one list: personal and assigned, with the member's own state", () => {
  const own = toMemberTask(T({ id: 1, kind: "personal", visibility: "private", due: { date: "2026-11-07", time: null }, priority: "high", steps: [{ id: 1, title: "a", done: true }, { id: 2, title: "b", done: false }] }), ME);
  assert.equal(own.own, true);
  assert.equal(own.high, true);
  assert.equal(own.stepsDone, 1);
  assert.equal(own.stepsTotal, 2);
  assert.equal(checkState(own), "false");
  assert.equal(tickAction(own), "done");

  const asg = toMemberTask(T({ id: 2, kind: "assigned", people: [person()] }), ME);
  assert.equal(asg.own, false);
  assert.equal(asg.stepsDone, 2);
  assert.equal(asg.stepsTotal, 3);
  assert.equal(tickAction(asg), "done");

  const waiting = toMemberTask(T({ id: 3, kind: "assigned", status: "review", people: [person({ done_at: "2026-11-07T09:00:00Z", state: "done" })] }), ME);
  assert.equal(waiting.waiting, true);
  assert.equal(waiting.done, true);
  assert.equal(checkState(waiting), "mixed");
  assert.equal(tickAction(waiting), null);
  assert.deepEqual(statePill(waiting), { text: "Waiting for OK", tone: "work" });

  const ok = toMemberTask(T({ id: 4, kind: "assigned", status: "approved", people: [person({ done_at: "2026-11-06T09:00:00Z" })] }), ME);
  assert.equal(ok.approved, true);
  assert.equal(ok.waiting, false);
  assert.deepEqual(statePill(ok), { text: "Approved", tone: "ok" });

  const multi = toMemberTask(T({ id: 5, kind: "assigned", status: "open", people: [person({ done_at: "2026-11-07T09:00:00Z" }), person({ member_id: 8, done_at: null })] }), ME);
  assert.equal(multi.waiting, true, "my part ticked, others still working");

  const legacy = toMemberTask(T({ id: 6, due_at: "2026-11-09T11:30:00" }), ME);
  assert.equal(legacy.own, false);
  assert.deepEqual(legacy.due, { date: "2026-11-09", time: "11:30" });

  const undo = toMemberTask(T({ id: 7, kind: "personal", status: "done", my_undo: { activity_id: 44, action: "done", until: "", seconds_left: 290 } }), ME);
  assert.deepEqual({ activityId: undo.undo?.activityId, secondsLeft: undo.undo?.secondsLeft }, { activityId: 44, secondsLeft: 290 });
});

test("sort, merge by rev, filters and counts", () => {
  const a = toMemberTask(T({ id: 1, kind: "personal", created_at: "2026-11-01T10:00:00Z" }), ME);
  const b = toMemberTask(T({ id: 2, kind: "assigned", created_at: "2026-11-03T10:00:00Z", people: [person()] }), ME);
  const c = toMemberTask(T({ id: 3, kind: "personal", status: "done", created_at: "2026-11-05T10:00:00Z", status_changed_at: "2026-11-06T10:00:00Z" }), ME);
  const sorted = sortTasks([a, c, b]);
  assert.deepEqual(sorted.map((t) => t.id), [2, 1, 3]);
  assert.deepEqual(filterCounts(sorted), { all: 3, from: 1, own: 2 });
  assert.deepEqual(filterTasks(sorted, "own").map((t) => t.id), [1, 3]);
  assert.deepEqual(filterTasks(sorted, "from").map((t) => t.id), [2]);
  const stale = { ...a, rev: 0, title: "old" };
  const newer = { ...a, rev: 5, title: "new" };
  assert.equal(mergeTasks([a], [stale]).find((t) => t.id === 1)?.title, "T");
  assert.equal(mergeTasks([a], [newer]).find((t) => t.id === 1)?.title, "new");
  assert.deepEqual(mergeTasks([a, b], [], [2]).map((t) => t.id), [1]);
});

test("due words and sub lines (boards MemberTasks / MemberHome)", () => {
  assert.deepEqual(dueText({ date: "2026-11-06", time: null }, NOW), { text: "Overdue · due yesterday", over: true, today: false });
  assert.equal(dueText({ date: "2026-11-02", time: null }, NOW).text, "Overdue · due Mon 2 Nov");
  assert.deepEqual(dueText({ date: "2026-11-07", time: "17:00" }, NOW), { text: "Today, 5:00 PM", over: false, today: true });
  assert.equal(dueText({ date: "2026-11-07", time: "09:30" }, NOW).over, true);
  assert.equal(dueText({ date: "2026-11-08", time: null }, NOW).text, "Tomorrow");
  assert.equal(dueText({ date: "2026-11-09", time: null }, NOW).text, "Mon 9 Nov");
  assert.equal(dueText(null, NOW).text, "");

  const own = toMemberTask(T({ id: 1, kind: "personal", due: { date: "2026-11-07", time: null } }), ME);
  assert.equal(taskSub(own, "Ananya", NOW, { home: true }).text, "Today · your own task");
  assert.equal(taskSub(own, "Ananya", NOW).text, "Today");
  const asg = toMemberTask(T({ id: 2, kind: "assigned", due: { date: "2026-11-06", time: null }, people: [person()] }), ME);
  assert.deepEqual(taskSub(asg, "Ananya", NOW), { text: "Overdue · due yesterday · from Ananya · 2 of 3 steps", over: true });
  const ok = toMemberTask(T({ id: 3, kind: "assigned", status: "approved", people: [person({ done_at: "x" })] }), ME);
  assert.equal(taskSub(ok, "Ananya", NOW).text, "Approved · from Ananya");
  const nodate = toMemberTask(T({ id: 4, kind: "personal" }), ME);
  assert.equal(taskSub(nodate, "Ananya", NOW).text, "No date");

  const list = [own, asg, ok, nodate];
  assert.equal(tasksSub(list, NOW), "3 open · 2 due today or late");
  assert.equal(dueTodayCount(list, NOW), 1);
  assert.deepEqual(homeTasks(list, NOW).map((t) => t.id), [2, 1, 4]);
});

test("add sheet: Me · private only, due chips, validation (tasks §6.5)", () => {
  assert.deepEqual(dueFor("Today", NOW), { date: "2026-11-07", time: null });
  assert.deepEqual(dueFor("Tomorrow", NOW), { date: "2026-11-08", time: null });
  assert.deepEqual(dueFor("This week", NOW), { date: "2026-11-08", time: null }, "Saturday → Sunday");
  assert.deepEqual(dueFor("This week", new Date(2026, 10, 3)), { date: "2026-11-06", time: null }, "Tuesday → Friday");
  assert.deepEqual(dueFor("This week", new Date(2026, 10, 8)), { date: "2026-11-08", time: null }, "Sunday → today");
  assert.equal(dueFor("No date", NOW), null);

  const ok = personalTaskBody({ title: "  Call   the printer ", due: "Today", high: true, steps: ["Get quote", " ", "Pay"], note: " ring after 2 ", clientId: "web_abcdef12" }, NOW);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(ok.body, {
      title: "Call the printer",
      who: { member_ids: [], group_id: null, me: true },
      note: "ring after 2",
      due: { date: "2026-11-07", time: null },
      priority: "high",
      checklist: [{ title: "Get quote" }, { title: "Pay" }],
      client_id: "web_abcdef12",
    });
    assert.equal("created_via" in ok.body, false, "L19: the server sets it from the session");
  }
  assert.deepEqual(personalTaskBody({ title: " ", due: "Today", high: false, steps: [], note: "", clientId: "web_abcdef12" }, NOW), { ok: false, error: "Give the task a name first." });
  const many = personalTaskBody({ title: "x", due: "No date", high: false, steps: Array.from({ length: 51 }, (_, i) => `s${i}`), note: "", clientId: "web_abcdef12" }, NOW);
  assert.deepEqual(many, { ok: false, error: "A task can have up to 50 steps." });
});

test("Help (D4, L4): ask goes to Zinwe with the owner hint; P6 body", () => {
  assert.equal(askTip("Ananya"), "This goes to the Zinwe team, not to your company. For a quick answer, ask Ananya.");
  assert.equal(sentText("bug", "priya@kite.test"), "Thanks. Your report went to the Zinwe team. We will email priya@kite.test if we need more.");
  assert.equal(sentText("ask", ""), "Sent to the Zinwe team. We reply by email, usually within a working day.");
  assert.equal(sentText("idea", ""), "Thanks. Your idea went to the Zinwe team.");
  const b = issueBody("ask", "  How do I undo? ", { path: "/member", browser: "Chrome on Windows", width: 1440 });
  assert.equal(b.ok, true);
  if (b.ok) assert.deepEqual(b.body, { kind: "question", description: "How do I undo?", page: "Zinwe web", context: { path: "/member", browser: "Chrome on Windows", width: "1440" } });
  const bug = issueBody("bug", "broken", { path: "/member", browser: "x", width: 390 });
  assert.equal(bug.ok && bug.body.kind, "problem");
  const idea = issueBody("idea", "dark mode", { path: "/member", browser: "x", width: 390 });
  assert.equal(idea.ok && idea.body.kind, "idea");
  assert.equal(issueBody("bug", "  ", { path: "/", browser: "", width: 0 }).ok, false);
  assert.equal(issueBody("ask", "x".repeat(2001), { path: "/", browser: "", width: 0 }).ok, false);
  assert.equal(searchHelp("").length, 4);
  assert.deepEqual(searchHelp("voice").map((t) => t.q), ["Send a voice note"]);
  assert.deepEqual(searchHelp("UNDO task").map((t) => t.q), ["Mark a task done and undo it"]);
  assert.deepEqual(searchHelp("zzz"), []);
});

test("chat: unread counts, list order, times, seen words", () => {
  const admin: AdminMessageJSON[] = [
    { id: 1, sender: "owner", title: "", body: "hi", created_at: "2026-11-07T09:00:00Z", read_by_owner: true, read_by_member: false },
    { id: 2, sender: "owner", title: "", body: "x", created_at: "2026-11-07T09:01:00Z", read_by_owner: true, read_by_member: true },
    { id: 3, sender: "member", title: "", body: "y", created_at: "2026-11-07T09:02:00Z", read_by_owner: false, read_by_member: true },
  ];
  assert.equal(adminUnread(admin), 1);
  const convs: ConversationJSON[] = [
    { id: 1, kind: "group", name: "Design", unread: 2, last: null, last_message_at: "2026-11-06T10:00:00Z" },
    { id: 2, kind: "direct", name: "Ravi", unread: 0, last: null, last_message_at: "2026-11-07T10:00:00Z" },
  ];
  assert.equal(chatUnread(convs, admin), 3);
  assert.deepEqual(chatList(convs).map((c) => c.id), [2, 1]);
  assert.equal(chatTime(new Date(2026, 10, 7, 14, 58).toISOString(), NOW), "2:58 PM");
  assert.equal(chatTime(new Date(2026, 10, 3, 9, 0).toISOString(), NOW), "Tue");
  assert.equal(chatTime(new Date(2026, 9, 20, 9, 0).toISOString(), NOW), "20 Oct");
  assert.equal(chatTime(null, NOW), "");
  assert.equal(seenWord("admin", 0), "Sent");
  assert.equal(seenWord("direct", 1), "Seen");
  assert.equal(seenWord("group", 3), "Seen by 3");
});

test("approved line says when the owner OK'd it", () => {
  assert.equal(whenText(new Date(2026, 10, 7, 11, 5).getTime(), NOW), "today, 11:05 AM");
  assert.equal(whenText(new Date(2026, 10, 6, 18, 10).getTime(), NOW), "yesterday, 6:10 PM");
  assert.equal(whenText(new Date(2026, 10, 2, 9, 0).getTime(), NOW), "Mon 2 Nov");
  assert.equal(whenText(0, NOW), "");
  const ok = toMemberTask(
    T({ id: 9, kind: "assigned", status: "approved", status_changed_at: new Date(2026, 10, 7, 11, 5).toISOString(), people: [person({ done_at: new Date(2026, 10, 7, 9, 0).toISOString() })] }),
    ME,
  );
  assert.equal(taskSub(ok, "Ananya", NOW).text, "Approved today, 11:05 AM · from Ananya");
});
