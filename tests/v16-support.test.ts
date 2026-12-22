/**
 * v1.6 HOME-01: the Home Help sheet's rows, tickets and help search (support.ts has no runtime imports).
 * Screen capture is manual (it needs a browser permission prompt).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { FAQS, GUIDE_STEPS } from "../src/content/help.ts";
import { HELP_RESULTS_MAX, SUPPORT_PAGE, SUPPORT_ROWS, searchHelp, ticketFor } from "../src/dashboard/overview/support.ts";

const row = (id: string) => SUPPORT_ROWS.find((r) => r.id === id)!;

test("rows: five, in the board's order, with the right categories", () => {
  assert.deepEqual(
    SUPPORT_ROWS.map((r) => [r.id, r.category]),
    [["report", "problem"], ["ask", "question"], ["search", null], ["idea", "idea"], ["billing", "billing"]],
  );
  assert.equal(row("report").sub, "We add a screenshot and your device details");
});

test("ticketFor: ask, idea and billing send their category and the page; empty text and other rows send nothing", () => {
  assert.deepEqual(ticketFor(row("ask"), "  PC is Offline "), { category: "question", message: "PC is Offline", page: SUPPORT_PAGE });
  assert.equal(ticketFor(row("idea"), "dark mode")?.category, "idea");
  assert.equal(ticketFor(row("billing"), "invoice")?.category, "billing");
  assert.equal(ticketFor(row("ask"), "   "), null);
  assert.equal(ticketFor(row("search"), "x"), null);
  assert.equal(ticketFor(row("report"), "x"), null, "problems go through the issue report, not a ticket");
});

test("searchHelp: 'offline' finds the FAQ about an Offline PC", () => {
  const hits = searchHelp("offline", GUIDE_STEPS, FAQS);
  assert.ok(hits.some((h) => h.kind === "faq" && h.title.startsWith("A PC says")));
  assert.equal(hits.find((h) => h.kind === "faq")?.to, "/app/help#tab=support&faq=0", "a hit opens its own answer on the Support tab");
  const last = FAQS.length - 1;
  assert.equal(searchHelp(FAQS[last]!.q, GUIDE_STEPS, FAQS).find((h) => h.kind === "faq")?.to, `/app/help#tab=support&faq=${last}`);
});

test("searchHelp: case does not matter, words may come in any order, a miss is empty", () => {
  assert.equal(searchHelp("OFFLINE", GUIDE_STEPS, FAQS).length, searchHelp("offline", GUIDE_STEPS, FAQS).length);
  assert.ok(searchHelp("team add", GUIDE_STEPS, FAQS).some((h) => h.kind === "step" && h.title === "Add your team"));
  assert.deepEqual(searchHelp("zzzqx", GUIDE_STEPS, FAQS), []);
  assert.deepEqual(searchHelp("   ", GUIDE_STEPS, FAQS), []);
});

test("searchHelp: at most 6 results, guide steps before questions", () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ q: `Question ${i} about pcs`, a: "x" }));
  const hits = searchHelp("pc", GUIDE_STEPS, many);
  assert.equal(hits.length, HELP_RESULTS_MAX);
  assert.equal(hits[0].kind, "step");
});
