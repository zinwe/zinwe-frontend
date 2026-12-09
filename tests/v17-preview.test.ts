/** CHAT-03 link preview model: only a title + site makes a card; the cache keeps answers (also "no card"). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Limiter, PreviewCache, createPreviewClient, parsePreview } from "../src/lib/chatPreviewModel.ts";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
test("parsePreview: a card needs title and site; the icon only as an inlined image (no third-party host is called)", () => {
  assert.deepEqual(parsePreview({ title: " BluePeak demo ", site: "bluepeak.example", icon: PNG }), { title: "BluePeak demo", site: "bluepeak.example", icon: PNG });
  for (const bad of ["https://bluepeak.example/f.png", "http://s.example/f.png", "javascript:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", "data:image/svg+xml;base64,PHN2Zz4=", "data:image/png;base64,AAAA\" onerror=\"x", "data:image/png;base64," + "A".repeat(13_000)]) {
    assert.equal(parsePreview({ title: "T", site: "s.example", icon: bad })?.icon, "", bad.slice(0, 40));
  }
  assert.equal(parsePreview({ title: "<img src=x onerror=alert(1)>", site: "s.example" })?.title, "<img src=x onerror=alert(1)>");
  assert.equal(parsePreview({ title: "T", site: "s.example", icon: 5 })?.icon, "");
  assert.equal(parsePreview({ title: "", site: "s.example" }), null);
  assert.equal(parsePreview({ title: "T" }), null);
  assert.equal(parsePreview(null), null);
  assert.equal(parsePreview([]), null);
  assert.equal(parsePreview({ detail: "not found" }), null);
});

test("PreviewCache: remembers a miss, drops the oldest past its size", () => {
  const c = new PreviewCache(2);
  c.set("a", null);
  c.set("b", { title: "B", site: "b", icon: "" });
  assert.ok(c.has("a") && c.get("a") === null);
  c.set("c", null);
  assert.equal(c.has("a"), false);
  assert.equal(c.get("zzz"), undefined);
  assert.equal(c.get("b")?.title, "B");
});

const wait = () => new Promise((r) => setTimeout(r, 0));
class Err extends Error {
  status: number;
  retryAfter: number | null;
  constructor(status: number, retryAfter: number | null = null) {
    super("e" + status);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}
const OK = { title: "T", site: "s.example", icon: "" };

test("preview client: 200 gives the card and is asked once", async () => {
  let n = 0;
  const c = createPreviewClient({ request: async () => (n++, OK) });
  assert.deepEqual(await c.fetch("https://a.example/x"), OK);
  assert.deepEqual(await c.fetch("https://a.example/x"), OK);
  assert.equal(n, 1);
  assert.deepEqual(c.cached("https://a.example/x"), OK);
  assert.equal(c.canFetch("https://a.example/x"), false);
});

test("preview client: 404 / 400 / 410 / 422 are remembered as no card", async () => {
  for (const status of [404, 400, 410, 422]) {
    let n = 0;
    const c = createPreviewClient({ request: async () => { n++; throw new Err(status); } });
    assert.equal(await c.fetch("https://a.example/"), null);
    assert.equal(c.cached("https://a.example/"), null);
    await c.fetch("https://a.example/");
    assert.equal(n, 1, String(status));
  }
});

test("preview client: failures cool down and are retried later (429 honours Retry-After)", async () => {
  for (const [status, retry] of [[429, null], [500, null], [503, null], [401, null], [0, null], [429, 120]] as const) {
    let t = 1000;
    let fail = true;
    let n = 0;
    const c = createPreviewClient({ now: () => t, cooldownMs: 30_000, request: async () => { n++; if (fail) throw new Err(status, retry); return OK; } });
    assert.equal(await c.fetch("https://a.example/"), null);
    assert.equal(c.cached("https://a.example/"), undefined, `${status} not cached`);
    assert.equal(c.canFetch("https://a.example/"), false, `${status} cooling`);
    t += 31_000;
    assert.equal(c.canFetch("https://a.example/"), retry ? false : true, `${status} after 31 s`);
    t += 100_000;
    assert.equal(c.canFetch("https://a.example/"), true);
    fail = false;
    assert.deepEqual(await c.fetch("https://a.example/"), OK);
    assert.equal(n, 2);
  }
});

test("preview client: not http(s) is never asked; at most 3 run at once", async () => {
  let live = 0;
  let peak = 0;
  const c = createPreviewClient({ maxParallel: 3, request: async () => { live++; peak = Math.max(peak, live); await wait(); await wait(); live--; return OK; } });
  assert.equal(c.canFetch("javascript:alert(1)"), false);
  assert.equal(await c.fetch("ftp://x.example/"), null);
  await Promise.all(Array.from({ length: 10 }, (_, i) => c.fetch(`https://a.example/${i}`)));
  assert.equal(peak, 3);
});

test("Limiter keeps order and releases on failure", async () => {
  const l = new Limiter(1);
  const log: string[] = [];
  const a = l.run(async () => { await wait(); log.push("a"); throw new Error("x"); }).catch(() => log.push("a!"));
  const b = l.run(async () => { log.push("b"); });
  await Promise.all([a, b]);
  assert.deepEqual(log, ["a", "a!", "b"]);
});
