/** CHAT-03: classify.ts table tests (phone, email, code / OTP, address, link, @Name, task mention, plain). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { classify, findAddress, groupOtp, isPlain, windowStart, MAX_CHIPS, WINDOW_LINES } from "../src/dashboard/chat/classify.ts";

const kinds = (t: string, names: string[] = []) => classify(t, { mentionNames: names }).cards.map((c) => c.k);

test("plain text has no cards and no special tokens", () => {
  const s = classify("See you at the stand-up, 9 people coming.");
  assert.ok(isPlain(s));
  assert.deepEqual(s.cards, []);
});

test("phone and email each get a chip, in the order they appear, and stay in the text", () => {
  const s = classify("Front desk if we run late: +1 512 555 0142, events@bluepeak.example");
  assert.deepEqual(s.cards.map((c) => c.k), ["phone", "email"]);
  const phone = s.cards[0];
  assert.ok(phone.k === "phone" && phone.actHref === "tel:+15125550142" && phone.actLabel === "Call");
  const mail = s.cards[1];
  assert.ok(mail.k === "email" && mail.actHref === "mailto:events@bluepeak.example");
  assert.deepEqual(s.chipped, ["phone+1 512 555 0142", "emailevents@bluepeak.example"]);
  assert.equal(s.tokens.map((t) => t.text).join(""), "Front desk if we run late: +1 512 555 0142, events@bluepeak.example");
});

test("the same phone twice is one chip", () => {
  assert.deepEqual(kinds("Call 98100 00000 or 98100 00000"), ["phone"]);
});

test("sign-in code: needs a keyword, groups 6 digits, copies the raw digits", () => {
  const s = classify("Staging sign-in code: 482913. Works for 10 minutes.");
  const c = s.cards[0];
  assert.ok(c.k === "otp" && c.val === "482 913" && c.raw === "482913" && c.big && c.actHref === "");
  assert.deepEqual(kinds("OTP is 4821"), ["otp"]);
  assert.deepEqual(kinds("I need 482913 apples"), []);
  assert.deepEqual(kinds("Your code is 123456789"), []);
  assert.equal(groupOtp("12345678"), "1234 5678");
  assert.equal(groupOtp("1234"), "1234");
});

test("a fenced code block becomes a code card and leaves the text", () => {
  const s = classify("Run this once the fix is merged:\n```sh\nnpm run migrate -- --env=staging\n```");
  assert.deepEqual(s.cards, [{ k: "code", code: "npm run migrate -- --env=staging" }]);
  assert.equal(s.tokens.map((t) => t.text).join(""), "Run this once the fix is merged:");
  assert.deepEqual(kinds("```\n```"), []);
});

test("address: street + number + postal code or commas; label and last full stop dropped; map link", () => {
  const s = classify("Demo address: BluePeak, 410 Congress Ave, Floor 6, Austin, TX 78701");
  const a = s.cards[0];
  assert.ok(a.k === "address");
  assert.equal(a.val, "BluePeak, 410 Congress Ave, Floor 6\nAustin, TX 78701");
  assert.equal(a.actLabel, "Open map");
  assert.ok(a.actHref.startsWith("https://www.google.com/maps/search/?api=1&query=BluePeak%2C%20410"));
  assert.equal(findAddress("Meet at 12 Park Street 560001."), "Meet at 12 Park Street 560001");
  assert.equal(findAddress("Take 2 cups of water"), null);
  assert.equal(findAddress("I live on Main Street"), null);
});

test("links give a card to try (max 2, no repeats); plain link text stays a url token", () => {
  const s = classify("a https://x.example/a b https://x.example/a c https://y.example/b d https://z.example/c");
  assert.deepEqual(s.cards.map((c) => c.k === "link" && c.host), ["x.example", "y.example"]);
  assert.equal(s.tokens.filter((t) => t.kind === "url").length, 4);
});

test("@Name only for known names; task #12 is a task mention", () => {
  const s = classify("@Priya please look at task #12, @nobody too", { mentionNames: ["Priya"] });
  assert.deepEqual(s.tokens.filter((t) => t.kind !== "text").map((t) => [t.kind, t.text]), [["mention", "@Priya"], ["task", "task #12"]]);
  assert.equal(s.tokens.find((t) => t.kind === "task" && t.taskId === 12) !== undefined, true);
  assert.equal(classify("mail a@b.example", { mentionNames: ["b"] }).tokens.some((t) => t.kind === "mention"), false);
});

test("every kind in one line stays under the chip cap", () => {
  const s = classify("code 482913, 98100 00000, a@b.example, c@d.example, e@f.example, 12 Park Street 560001");
  assert.ok(s.cards.length <= MAX_CHIPS);
});

test("window: short threads draw everything; long ones the newest 200, 200 more per page", () => {
  assert.equal(windowStart(200, 0), 0);
  assert.equal(windowStart(500, 0), 500 - WINDOW_LINES);
  assert.equal(windowStart(500, 1), 100);
  assert.equal(windowStart(500, 2), 0);
});
