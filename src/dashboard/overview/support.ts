/**
 * The Home "Help" shortcut as data (v1.6 HOME-01, board DashHome "Help and support"): the five rows, the ticket each
 * one sends, and the help search. No React and no runtime imports, so node tests can reach it.
 */
import type { OpenTicketPayload, SupportCategory } from "../../lib/api/support";

export type SupportRowId = "report" | "ask" | "search" | "idea" | "billing";

export interface SupportRow {
  id: SupportRowId;
  label: string;
  sub: string;
  /** The support ticket category it sends; `problem` goes through the issue report (screenshot + details); null = no message. */
  category: SupportCategory | null;
}

/** In the order the board draws them. */
export const SUPPORT_ROWS: readonly SupportRow[] = [
  { id: "report", label: "Report a problem", sub: "We add a screenshot and your device details", category: "problem" },
  { id: "ask", label: "Ask support", sub: "Message the Zinwe team", category: "question" },
  { id: "search", label: "Search help", sub: "Setup steps and common questions", category: null },
  { id: "idea", label: "Request a feature", sub: "Tell us what would help your team", category: "idea" },
  { id: "billing", label: "Billing question", sub: "Plans, invoices and payments", category: "billing" },
];

export const SUPPORT_PAGE = "/app#support";

/** The ticket a row sends with this text; null for rows that don't send a ticket, or an empty text. */
export function ticketFor(row: SupportRow, text: string): OpenTicketPayload | null {
  const message = text.trim();
  if (!row.category || row.id === "report" || !message) return null;
  return { category: row.category, message, page: SUPPORT_PAGE };
}

export interface HelpHit {
  kind: "step" | "faq";
  title: string;
  body: string;
  /** Where it opens: the guide tab for a step, the Support tab (the questions) for an FAQ. */
  to: string;
}

export const HELP_RESULTS_MAX = 6;

const words = (q: string): string[] => q.toLowerCase().split(/\s+/).filter(Boolean);

/** Case-insensitive; every word must appear in the title or body, in any order; guide steps first; at most 6. */
export function searchHelp(query: string, steps: ReadonlyArray<{ title: string; body: string }>, faqs: ReadonlyArray<{ q: string; a: string }>): HelpHit[] {
  const w = words(query);
  if (!w.length) return [];
  const has = (hay: string) => {
    const lower = hay.toLowerCase();
    return w.every((x) => lower.includes(x));
  };
  const hits: HelpHit[] = [
    ...steps.filter((s) => has(`${s.title} ${s.body}`)).map((s): HelpHit => ({ kind: "step", title: s.title, body: s.body, to: "/app/help#tab=get-started" })),
    ...faqs.flatMap((f, i) => (has(`${f.q} ${f.a}`) ? [{ kind: "faq", title: f.q, body: f.a, to: `/app/help#tab=support&faq=${i}` } as HelpHit] : [])),
  ];
  return hits.slice(0, HELP_RESULTS_MAX);
}
