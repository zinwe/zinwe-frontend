/** BE-03 (F8): wording of the Team card's "Phone and web app" block. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { confirmAllText, confirmOffText, countOnly, countWords, lastUsedWords, offLine, offNote, sessionKind, sessionSub } from "../src/dashboard/team/appAccessModel.ts";

const NOW = new Date(2026, 10, 7, 15, 0).getTime(); // Sat 7 Nov 2026, 3 PM
const S = (platform: string, iso: string) => ({ id: platform + iso, app: "zinwe", platform, device_name: "Pixel 8", last_used_at: iso });

test("kinds and the count line", () => {
  assert.equal(sessionKind({ platform: "android" }), "app");
  assert.equal(sessionKind({ platform: "ios" }), "app");
  assert.equal(sessionKind({ platform: "web" }), "web");
  assert.equal(sessionKind({ platform: "chrome" }), "extension");
  assert.equal(countWords([S("android", ""), S("web", "")]), "1 phone and 1 browser");
  assert.equal(countWords([S("android", ""), S("android", "")]), "2 phones");
  assert.equal(countWords([S("chrome", "")]), "1 browser");
  assert.equal(countWords([]), "");
  assert.equal(countOnly(1), "1 phone or browser");
  assert.equal(countOnly(3), "3 phones and browsers");
});

test("last used: today / yesterday / a date, device name and time only", () => {
  assert.equal(lastUsedWords(new Date(2026, 10, 7, 14, 41).toISOString(), NOW), "today, 2:41 PM");
  assert.equal(lastUsedWords(new Date(2026, 10, 6, 18, 10).toISOString(), NOW), "yesterday, 6:10 PM");
  assert.equal(lastUsedWords(new Date(2026, 10, 5, 9, 0).toISOString(), NOW), "Thu 5 Nov");
  assert.equal(lastUsedWords(new Date(2026, 10, 7, 0, 5).toISOString(), NOW), "today, 12:05 AM");
  assert.equal(lastUsedWords("x", NOW), "");
  assert.equal(sessionSub(S("web", new Date(2026, 10, 7, 14, 41).toISOString()), NOW), "Web app · last used today, 2:41 PM");
  assert.equal(sessionSub(S("android", "bad"), NOW), "Zinwe app");
});

test("L41 confirm step words and the off/note lines", () => {
  assert.equal(confirmOffText("Fatima Sheikh"), "Turn off app access for Fatima Sheikh? They are signed out of every phone and browser now.");
  assert.equal(confirmAllText("Fatima", "1 phone and 1 browser"), "Sign Fatima out of 1 phone and 1 browser? They can sign in again with a code sent to their email.");
  assert.equal(offLine("Michael"), "Off. Michael can’t use the phone app or the web app. Zinwe on the PC keeps working.");
  assert.equal(offNote(2), "Signed out of 2 phones and browsers.");
  assert.equal(offNote(0), "");
  assert.equal(offNote(2, [{ platform: "android" }, { platform: "web" }]), "Signed out of 1 phone and 1 browser.", "list loaded: kinds, not the bare count");
  assert.equal(offNote(2, []), "Signed out of 2 phones and browsers.");
  assert.equal(offNote(2, null), "Signed out of 2 phones and browsers.");
});
