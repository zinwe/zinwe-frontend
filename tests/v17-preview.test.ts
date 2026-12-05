/** CHAT-03 link preview model: only a title + site makes a card; the cache keeps answers (also "no card"). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { PreviewCache, parsePreview } from "../src/lib/chatPreviewModel.ts";

test("parsePreview: a card needs title and site; icon only over https", () => {
  assert.deepEqual(parsePreview({ title: " BluePeak demo ", site: "bluepeak.example", icon: "https://bluepeak.example/f.png" }), { title: "BluePeak demo", site: "bluepeak.example", icon: "https://bluepeak.example/f.png" });
  assert.equal(parsePreview({ title: "T", site: "s.example", icon: "http://s.example/f.png" })?.icon, "");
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
