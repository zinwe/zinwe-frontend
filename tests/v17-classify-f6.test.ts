/** CHAT-03 wave 3 (F6 fixer): one-line fences, sign-in code and address false positives, bubbleView, scroll anchor. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { anchoredTop, bubbleView, classify, findAddress, MAX_FENCES } from "../src/dashboard/chat/classify.ts";

const kinds = (t: string) => classify(t).cards.map((c) => c.k);
const text = (t: string, fences = true) => classify(t, { fences }).tokens.map((x) => x.text).join("");

test("one-line fences: no text is lost, a language tag needs a line break after it", () => {
  assert.deepEqual(classify("run ```npm install``` please").cards, [{ k: "code", code: "npm install" }]);
  assert.equal(text("run ```npm install``` please"), "run please");
  assert.deepEqual(classify("text with ```a``` and more").cards, [{ k: "code", code: "a" }]);
  assert.equal(text("text with ```a``` and more"), "text with and more");
  assert.deepEqual(classify("```sh\nls -la```").cards, [{ k: "code", code: "ls -la" }]);
  assert.deepEqual(classify("```js\nlet a = 1\n```").cards, [{ k: "code", code: "let a = 1" }]);
});

test("an empty fence stays in the text; fences:false leaves the whole text alone", () => {
  assert.equal(text("keep ``` ``` this"), "keep ``` ``` this");
  assert.equal(text("a\n```\n```"), "a\n```\n```");
  const s = classify("see ```x = 1``` ok", { fences: false });
  assert.deepEqual(s.cards, []);
  assert.equal(text("see ```x = 1``` ok", false), "see ```x = 1``` ok");
});

test("several fences each get a card, up to the cap; the rest stay as written", () => {
  const s = classify("```a``` mid ```b``` and ```c``` then ```d``` end");
  assert.deepEqual(s.cards.map((c) => c.k === "code" && c.code), ["a", "b", "c"]);
  assert.equal(MAX_FENCES, 3);
  assert.ok(text("```a``` mid ```b``` and ```c``` then ```d``` end").includes("```d```"));
});

test("sign-in code: not for postal, zip, pin, promo, error or invoice codes, nor inside a link", () => {
  for (const t of ["PIN code 560001", "Karnataka, PIN 560001", "promo code 2024", "error code 5003", "zip code 78701", "Zip code 400001", "invoice code 2024", "My code 123456"]) {
    assert.deepEqual(kinds(t).filter((k) => k === "otp"), [], t);
  }
  assert.deepEqual(kinds("open https://x.example/cb?code=123456 now").filter((k) => k === "otp"), []);
  assert.deepEqual(kinds("Your login code is 482913"), ["otp"]);
  assert.deepEqual(kinds("Your verification code: 7391"), ["otp"]);
  assert.deepEqual(kinds("security code 123-456"), ["otp"]);
});

test("a pin code in an address gives the address chip only", () => {
  assert.deepEqual(kinds("Ship to 12 MG Road, Bangalore, Karnataka, PIN code 560001"), ["address"]);
  assert.deepEqual(kinds("OTP 560001 for 12 MG Road, Bangalore 560001"), ["address"]);
});

test("address: everyday lines with short street words are not addresses", () => {
  for (const t of ["Pick 3 items on the way, then call me, ok", "We had 2 dr visits today, tomorrow, and Friday", "Got 5 ct of paper, 3 boxes, done", "Add 2 cups, 1 lane, and a st of ideas"]) {
    assert.deepEqual(kinds(t), [], t);
  }
});

test("address starts at the house number; a short venue name before it stays, prose does not", () => {
  assert.equal(findAddress("My pin code is 560001, ship to 12 MG Road, Bangalore 560001"), "12 MG Road, Bangalore 560001");
  assert.equal(findAddress("Venue: BluePeak, 410 Congress Ave, Austin 78701"), "BluePeak\n410 Congress Ave, Austin 78701");
  assert.equal(findAddress("Ship to 410 Congress Ave, Floor 6, Austin, TX 78701"), "410 Congress Ave, Floor 6\nAustin, TX 78701");
  assert.equal(findAddress("12 mg road, 560001"), null);
});

test("bubbleView: a link card shows only with a preview; a link with no card keeps its inline link", () => {
  const s = classify("see https://x.example/a and call +1 512 555 0142");
  const none = bubbleView(s, new Map([["https://x.example/a", null]]), true);
  assert.deepEqual(none.shown.map((c) => c.k), ["phone"]);
  assert.equal(none.carded.size, 0);
  assert.ok(none.chipped.has("phone+1 512 555 0142"));
  const some = bubbleView(s, new Map([["https://x.example/a", { title: "T", site: "x.example", icon: "" }]]), true);
  assert.deepEqual(some.shown.map((c) => c.k), ["link", "phone"]);
  assert.ok(some.carded.has("https://x.example/a"));
  const caption = bubbleView(s, new Map([["https://x.example/a", { title: "T" }]]), false);
  assert.deepEqual([caption.shown.length, caption.carded.size, caption.chipped.size], [0, 0, 0]);
});

test("anchoredTop keeps the line you read in place after lines are added above", () => {
  assert.equal(anchoredTop(120, 2000, 5200), 3320);
  assert.equal(anchoredTop(0, 1000, 1000), 0);
  assert.equal(anchoredTop(10, 1000, 900), 0);
});

test("L66: the tray's address rule: ordinal house number, up to 4 name words that may end in a comma", () => {
  const a = findAddress("Office is at 4th Floor, Prestige Tower, MG Road, Bengaluru 560001");
  assert.equal(a?.replace(/\n/g, ", "), "4th Floor, Prestige Tower, MG Road, Bengaluru 560001");
  assert.ok(findAddress("Meet at 22nd Main Road 560001"), "ordinal 22nd");
  assert.ok(findAddress("Come to 3rd Cross Rd 560001"), "ordinal 3rd");
  assert.ok(findAddress("Deliver to 12B Green Park Extension Sector, Delhi 110016"), "4 name words");
  assert.equal(findAddress("2 dr visits, 3 tests, 4 follow ups"), null);
  assert.equal(findAddress("We need 5 ct of paper, glue, tape"), null);
  assert.equal(findAddress("Pick 3rd party tools, then 4th Floor, Tower, Delhi"), null, "no street word, no address");
});

test("L66: street words and ordinal suffixes match in any casing, like the tray's (?i:)", () => {
  assert.ok(findAddress("Deliver to 12 MG sTreet, Pune 411001"), "sTreet");
  assert.ok(findAddress("Come to 3rd Cross rD 560001"), "rD");
  assert.ok(findAddress("Meet at 22Nd Main ROAD 560001"), "22Nd");
  assert.equal(findAddress("2 dR visits, 3 tests, 4 follow ups"), null, "short street words still need the shape");
});
