/** INT-17W (milestone 2.12 web): the L77 follow-ups after merging F2/F10, F4/F5 and F7/F9. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DAY_UNDO_MS, escapeTarget, TOAST_MS, TOAST_UNDO_MS, toastPlan, toggleInner } from "../src/dashboard/tasks2/sheetModel.ts";
import { DAY_BOARD_TOPICS } from "../src/dashboard/tasks2/dayBoardModel.ts";
import { topicsOf, touches } from "../src/dashboard/live/topics.ts";
import { APP_VERSION, pickAppVersion, WEB_VERSION } from "../src/lib/appVersion.ts";
import { applyAppVersion, packageVersion } from "../build/appVersion.ts";
import { MEMBER_NOTICE_LIVE, NOTICE_FALLBACK_URL, noticeLink, normaliseConsent } from "../src/member/model.ts";

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// ---- (a) Escape in "Add people or a group" closes the picker, not the sheet ----

test("L77 (1): Escape closes an open picker first, then the sheet", () => {
  assert.equal(escapeTarget("Escape", "who", { pick: true, ownerPick: -1 }), "picker");
  assert.equal(escapeTarget("Escape", "own", { pick: false, ownerPick: 0 }), "owner");
  assert.equal(escapeTarget("Escape", "who", { pick: false, ownerPick: -1 }), "sheet");
  assert.equal(escapeTarget("Escape", "own", { pick: false, ownerPick: -1 }), "sheet");
  assert.equal(escapeTarget("Enter", "who", { pick: true, ownerPick: -1 }), null);
});

test("int17 review 1/8: the list the key came from decides, never state order", () => {
  // Both lists open (only possible before toggleInner; kept as a guard): Escape in item 3's list closes THAT list.
  assert.equal(escapeTarget("Escape", "own", { pick: true, ownerPick: 2 }), "owner");
  assert.equal(escapeTarget("Escape", "who", { pick: true, ownerPick: 2 }), "picker");
  // A key from a list that is closed closes the one that is open, before the sheet.
  assert.equal(escapeTarget("Escape", "who", { pick: false, ownerPick: 1 }), "owner");
  assert.equal(escapeTarget("Escape", "own", { pick: true, ownerPick: -1 }), "picker");
});

test("int17 review 1/8: opening one inner list closes the other", () => {
  assert.deepEqual(toggleInner("who", { pick: false, ownerPick: 0 }), { pick: true, ownerPick: -1 });
  assert.deepEqual(toggleInner("who", { pick: true, ownerPick: -1 }), { pick: false, ownerPick: -1 });
  assert.deepEqual(toggleInner("own", { pick: true, ownerPick: -1 }, 0), { pick: false, ownerPick: 0 });
  assert.deepEqual(toggleInner("own", { pick: false, ownerPick: 0 }, 0), { pick: false, ownerPick: -1 });
  assert.deepEqual(toggleInner("own", { pick: false, ownerPick: 0 }, 2), { pick: false, ownerPick: 2 });
  const form = src("src/dashboard/tasks2/TaskForm.tsx");
  assert.ok(form.includes('set(toggleInner("who", f))') && form.includes('set(toggleInner("own", f, i))'), "both openers go through toggleInner");
  assert.ok(form.includes('e.currentTarget.classList.contains("tv-who") ? "who" : "own"'), "the handler names the list the key came from");
});

test("L77 (1): the sheet form stops the picker's Escape before the dialog sees it", () => {
  const form = src("src/dashboard/tasks2/TaskForm.tsx");
  assert.match(form, /className="tv-who" onKeyDown=\{onInnerEscape\}/);
  assert.match(form, /className="tv-own" onKeyDown=\{onInnerEscape\}/);
  const handler = form.slice(form.indexOf("const onInnerEscape"), form.indexOf("const body ="));
  assert.ok(handler.includes("e.stopPropagation()") && handler.includes("e.preventDefault()"), "the picker keeps its Escape");
  assert.ok(handler.includes('.tv-own button[aria-expanded="true"]'), "an item's list returns focus to that item's own button");
  assert.ok(handler.includes("{ pick: false }") && handler.includes("opener?.focus()"), "closes the picker, focus back on its button");
});

// ---- (b) the 3 s Undo toast is for Day board actions only ----

test("L77 (2): Day board Undo 3 s with 'Approved ·'; every other toast keeps its old time and words", () => {
  assert.deepEqual(toastPlan("Approved", true, { day: true }), { ms: DAY_UNDO_MS, text: "Approved ·" });
  assert.equal(DAY_UNDO_MS, 3000);
  assert.deepEqual(toastPlan("Sent to Ravi · due today 5:00 PM.", true), { ms: TOAST_UNDO_MS, text: "Sent to Ravi · due today 5:00 PM." });
  // L83 (1) (v1.8): every toast with an Undo is 3 s; the words stay as they were.
  assert.equal(TOAST_UNDO_MS, 3000);
  assert.deepEqual(toastPlan("Moved to Today.", false, { day: true }), { ms: TOAST_MS, text: "Moved to Today." });
  assert.deepEqual(toastPlan("Saved.", false), { ms: 4500, text: "Saved." });
});

test("L77 (2): only the Day board asks for the short toast", () => {
  const day = src("src/dashboard/tasks2/DayBoard.tsx");
  assert.match(day, /say\("Approved", \(\) => void undo\([^\n]*\), \{ day: true \}\)/);
  for (const f of ["QuickAdd.tsx", "TaskPanel.tsx", "TaskCard.tsx", "actions.ts", "TaskForm.tsx"]) {
    assert.ok(!src(`src/dashboard/tasks2/${f}`).includes("day: true"), `${f} keeps the normal toast`);
  }
  const toast = src("src/dashboard/tasks2/toast.tsx");
  assert.ok(toast.includes("toastPlan(") && !/\b3000\b/.test(toast), "useToast takes its times from toastPlan");
});

// ---- (c) VITE_APP_VERSION from package.json ----

test("L77 (5): the build sets VITE_APP_VERSION from package.json; an explicit value wins", () => {
  const pkg = src("package.json");
  const v = packageVersion(pkg);
  assert.match(v, /^\d+\.\d+\.\d+$/);
  assert.notEqual(v, "0.0.0", "package.json carries the web release version");
  assert.equal(packageVersion("{"), "");
  assert.equal(packageVersion('{"name":"x"}'), "");
  const env: Record<string, string | undefined> = {};
  assert.equal(applyAppVersion(env, new URL("../package.json", import.meta.url)), v);
  assert.equal(env.VITE_APP_VERSION, v);
  const given: Record<string, string | undefined> = { VITE_APP_VERSION: "1.7.9" };
  assert.equal(applyAppVersion(given, new URL("../package.json", import.meta.url)), "1.7.9");
  assert.equal(given.VITE_APP_VERSION, "1.7.9");
  assert.match(src("vite.config.ts"), /applyAppVersion\(process\.env, new URL\('\.\/package\.json', import\.meta\.url\), loadEnv\(mode, root, 'VITE_APP_VERSION'\)\)/);
});

test("int17 review 3/10: a .env file's VITE_APP_VERSION beats package.json; a shell value beats both", () => {
  const pkg = new URL("../package.json", import.meta.url);
  const v = packageVersion(src("package.json"));
  const fromFile: Record<string, string | undefined> = {};
  assert.equal(applyAppVersion(fromFile, pkg, { VITE_APP_VERSION: " 1.7.5 " }), "1.7.5");
  assert.equal(fromFile.VITE_APP_VERSION, "1.7.5");
  const shell: Record<string, string | undefined> = { VITE_APP_VERSION: "1.7.9" };
  assert.equal(applyAppVersion(shell, pkg, { VITE_APP_VERSION: "1.7.5" }), "1.7.9");
  assert.equal(shell.VITE_APP_VERSION, "1.7.9");
  const blank: Record<string, string | undefined> = {};
  assert.equal(applyAppVersion(blank, pkg, { VITE_APP_VERSION: "  " }), v, "an empty .env value falls back to package.json");
  assert.match(src("README.md"), /shell \/ CI variable or a `\.env\*` file/);
});

// ---- int17 review 5, 6, 9 ----

test("int17 review 5: the phone Day lane tabs style the selected tab by aria-selected (aria-pressed is gone)", () => {
  const css = src("src/dashboard/tasks2/tasks2.css");
  assert.ok(css.includes('.t7-tabs button[aria-selected="true"]{background:#fff'), "selected tab is the white pill");
  assert.ok(!css.includes('.t7-tabs button[aria-pressed'), "no rule left on the old attribute");
  const day = src("src/dashboard/tasks2/DayBoard.tsx");
  assert.ok(day.includes("aria-selected={tab === l.key}") && !/t7-tabs[\s\S]{0,400}aria-pressed/.test(day));
});

test("int17 review 6: the Day board reloads on the tasks live topic (task.placed / upsert / removed)", () => {
  for (const type of ["task.placed", "task.upsert", "task.removed"]) {
    assert.ok(touches(DAY_BOARD_TOPICS, topicsOf(type, { task_id: 7 })), type);
  }
  assert.ok(!touches(DAY_BOARD_TOPICS, topicsOf("chat.message.new", { member_id: 1 })), "a chat line does not reload the board");
  assert.match(src("src/dashboard/tasks2/DayBoard.tsx"), /useResource\(load, \{ pollMs: DAY_BOARD_POLL_MS, live: DAY_BOARD_TOPICS \}\)/);
});

test("int17 review 9: the owner live client sends the build's version (ticket header and auth frame)", () => {
  const hub = src("src/dashboard/live/hub.ts");
  assert.ok(hub.includes("appHeader: webAppHeader(APP_VERSION)") && hub.includes('client: { app: "web", version: APP_VERSION }'));
  const browser = src("src/lib/live/browser.ts");
  assert.ok(browser.includes('{ app: "web", version: APP_VERSION }') && !browser.includes('version: "1.7.0"'), "no second hardcoded version");
});

test("L77 (5): lib/appVersion uses the build's version, WEB_VERSION as the fallback", () => {
  assert.equal(pickAppVersion("1.7.2"), "1.7.2");
  assert.equal(pickAppVersion(" 1.8.0-rc.1 "), "1.8.0-rc.1");
  assert.equal(pickAppVersion(undefined), WEB_VERSION);
  assert.equal(pickAppVersion(""), WEB_VERSION);
  assert.equal(pickAppVersion("0.0.0"), WEB_VERSION, "the npm placeholder never goes out");
  assert.equal(pickAppVersion("dev"), WEB_VERSION);
  // Under plain Node there is no import.meta.env: the constant.
  assert.equal(APP_VERSION, WEB_VERSION);
  const member = src("src/lib/api/member.ts");
  assert.ok(member.includes("webAppHeader(APP_VERSION)") && !member.includes("import.meta.env"), "member.ts reads the one version");
});

// ---- (d) notice_url falls back to the privacy section until LG7 ----

test("L77 F7/F9 (1): the member notice link goes to the privacy section until LG7 adds the page", () => {
  assert.equal(MEMBER_NOTICE_LIVE, false);
  assert.deepEqual(noticeLink("/legal/member-notice"), { href: NOTICE_FALLBACK_URL, label: "Read how Zinwe handles your data" });
  assert.deepEqual(noticeLink("https://zinwe.io/legal/member-notice/?v=2026-10-22"), { href: NOTICE_FALLBACK_URL, label: "Read how Zinwe handles your data" });
  assert.deepEqual(noticeLink(""), { href: NOTICE_FALLBACK_URL, label: "Read how Zinwe handles your data" });
  assert.deepEqual(noticeLink(normaliseConsent({}).notice_url), { href: NOTICE_FALLBACK_URL, label: "Read how Zinwe handles your data" });
  // Any other page the server names is used as is.
  assert.deepEqual(noticeLink("/legal/privacy"), { href: "/legal/privacy", label: "Read the member notice" });
  assert.deepEqual(noticeLink("https://zinwe.io/legal/privacy"), { href: "https://zinwe.io/legal/privacy", label: "Read the member notice" });
  // Never a script or another host's protocol-relative link.
  // int17 review 2: browsers drop tab / newline inside a URL, so these would turn into //evil.example.
  for (const bad of ["javascript:alert(1)", "data:text/html,x", "//evil.example/x", "/\\evil.example", "/\t/evil.example/x", "/\n/evil.example", "/\r\n/evil.example", "https://zinwe.io/\u0000x", "/legal\u007f"]) {
    assert.equal(noticeLink(bad).href, NOTICE_FALLBACK_URL, bad);
  }
  // The fallback is a real section: /legal has the #privacy summary.
  assert.ok(src("src/content/site/legalSummary.ts").includes('id: "privacy"'));
  assert.ok(src("src/member/MemberLayout.tsx").includes("noticeLink(me.consent.notice_url)"));
});

test("L77 F7/F9 (1): LG7 turns the real notice on together with its page", () => {
  const hasPage = src("src/content/legal.ts").includes('slug: "member-notice"');
  assert.equal(MEMBER_NOTICE_LIVE, hasPage, "set MEMBER_NOTICE_LIVE in src/member/model.ts when the member-notice page lands (LG7)");
});
